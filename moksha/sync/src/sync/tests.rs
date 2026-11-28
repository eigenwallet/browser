use super::*;
use automerge::{transaction::Transactable, ActorId, AutoCommit, ROOT};
use moksha_store::log::ChangeRecord;
use std::{
    cell::{Cell, RefCell},
    collections::VecDeque,
    future,
    rc::Rc,
};

async fn temporary_document(actor: ActorId) -> Result<Document> {
    Document::open(
        &format!("document-test-{}", uuid::Uuid::new_v4()),
        actor,
        || Ok(()),
    )
    .await
}

#[derive(Clone, Default)]
struct RecordingEmitter(Rc<RefCell<Vec<SyncSummary>>>);

impl Emitter for RecordingEmitter {
    fn emit(&self, event: EngineEvent) {
        if let EngineEvent::SyncSummary(summary) = event {
            self.0.borrow_mut().push(summary);
        }
    }
}

#[derive(Default)]
struct FakeTransportState {
    requests: Vec<NetworkRequest>,
    lists: BTreeMap<ServerId, VecDeque<std::result::Result<String, TransportFailure>>>,
    uploads: BTreeMap<(ServerId, BlobId), VecDeque<std::result::Result<(), TransportFailure>>>,
    downloads:
        BTreeMap<(ServerId, BlobId), VecDeque<std::result::Result<Vec<u8>, TransportFailure>>>,
}

#[derive(Clone, Default)]
struct FakeTransport(Rc<RefCell<FakeTransportState>>);

impl FakeTransport {
    fn list(&self, server_id: ServerId, response: std::result::Result<String, TransportFailure>) {
        self.0
            .borrow_mut()
            .lists
            .entry(server_id)
            .or_default()
            .push_back(response);
    }

    fn upload(
        &self,
        server_id: ServerId,
        blob_id: BlobId,
        response: std::result::Result<(), TransportFailure>,
    ) {
        self.0
            .borrow_mut()
            .uploads
            .entry((server_id, blob_id))
            .or_default()
            .push_back(response);
    }

    fn download(
        &self,
        server_id: ServerId,
        blob_id: BlobId,
        response: std::result::Result<Vec<u8>, TransportFailure>,
    ) {
        self.0
            .borrow_mut()
            .downloads
            .entry((server_id, blob_id))
            .or_default()
            .push_back(response);
    }

    fn requests(&self) -> Vec<NetworkRequest> {
        self.0.borrow().requests.clone()
    }
}

impl SyncTransport for FakeTransport {
    fn execute(
        &self,
        request: NetworkRequest,
    ) -> LocalBoxFuture<'static, std::result::Result<NetworkOutput, TransportFailure>> {
        let result = {
            let mut state = self.0.borrow_mut();
            state.requests.push(request.clone());
            match request {
                NetworkRequest::List { server_id, .. } => state
                    .lists
                    .get_mut(&server_id)
                    .and_then(VecDeque::pop_front)
                    .expect("the fake list response must be configured")
                    .map(NetworkOutput::List),
                NetworkRequest::Upload {
                    server_id, blob_id, ..
                } => state
                    .uploads
                    .get_mut(&(server_id, blob_id))
                    .and_then(VecDeque::pop_front)
                    .expect("the fake upload response must be configured")
                    .map(|()| NetworkOutput::Upload),
                NetworkRequest::Download {
                    server_id, blob_id, ..
                } => state
                    .downloads
                    .get_mut(&(server_id, blob_id))
                    .and_then(VecDeque::pop_front)
                    .expect("the fake download response must be configured")
                    .map(NetworkOutput::Download),
            }
        };
        future::ready(result).boxed_local()
    }
}

#[derive(Clone, Default)]
struct PendingTransport {
    requests: Rc<RefCell<Vec<NetworkRequest>>>,
    dropped_requests: Rc<Cell<usize>>,
}

struct PendingRequestGuard(Rc<Cell<usize>>);

impl Drop for PendingRequestGuard {
    fn drop(&mut self) {
        self.0.set(self.0.get() + 1);
    }
}

impl SyncTransport for PendingTransport {
    fn execute(
        &self,
        request: NetworkRequest,
    ) -> LocalBoxFuture<'static, std::result::Result<NetworkOutput, TransportFailure>> {
        self.requests.borrow_mut().push(request);
        let guard = PendingRequestGuard(self.dropped_requests.clone());
        async move {
            let _guard = guard;
            future::pending().await
        }
        .boxed_local()
    }
}

async fn test_actor<T: SyncTransport>(
    document: Document,
    servers: Vec<ConfiguredServer>,
    key: [u8; 32],
    transport: T,
) -> SyncActor<RecordingEmitter, T> {
    let inventory = inventory(&document.log_records().expect("read test log"), &key)
        .expect("build test inventory");
    let startup_cutoff = inventory.blobs.keys().copied().collect();
    let mut secret = [19_u8; 32];
    let identity =
        identity::Keypair::ed25519_from_bytes(&mut secret).expect("derive test sync identity");
    SyncActor {
        document,
        emitter: RecordingEmitter::default(),
        settings: SyncSettings { key, identity },
        transport,
        servers: servers.into_iter().map(ServerState::new).collect(),
        inventory,
        startup_cutoff,
        downloading: BTreeMap::new(),
        uploading: BTreeSet::new(),
        activity: Activity::Idle,
        retry_max_elapsed: Some(Duration::ZERO),
        retry_max_interval: Duration::from_millis(1),
        sender: Weak::new(),
        timer_generation: 0,
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn only_transport_timeouts_rate_limits_and_server_errors_are_retried() {
    for reason in [
        SyncServerFailureReason::Timeout,
        SyncServerFailureReason::Network,
        SyncServerFailureReason::Http { status: 408 },
        SyncServerFailureReason::Http { status: 429 },
        SyncServerFailureReason::Http { status: 500 },
        SyncServerFailureReason::Http { status: 599 },
    ] {
        assert!(TransportFailure::new(reason, "transient").is_transient());
    }
    for reason in [
        SyncServerFailureReason::Http { status: 400 },
        SyncServerFailureReason::Http { status: 401 },
        SyncServerFailureReason::Http { status: 404 },
        SyncServerFailureReason::InvalidResponse,
        SyncServerFailureReason::InvalidInventory,
        SyncServerFailureReason::Integrity,
        SyncServerFailureReason::InconsistentSize,
        SyncServerFailureReason::ListedBlobMissing,
    ] {
        assert!(!TransportFailure::new(reason, "permanent").is_transient());
    }
}

async fn assert_a_retry_tick_only_relists_the_server_that_is_due() {
    let first = ConfiguredServer::new("https://first.example".to_owned());
    let second = ConfiguredServer::new("https://second.example".to_owned());
    let document = temporary_document(ActorId::from([10_u8; 16]))
        .await
        .expect("open test document");
    let mut actor = test_actor(
        document,
        vec![first, second],
        [30_u8; 32],
        PendingTransport::default(),
    )
    .await;
    let now = Instant::now();
    for server in &mut actor.servers {
        server.record_success(BTreeMap::new(), 1, now);
    }
    actor.servers[0]
        .record_unavailable(
            SyncServerFailure {
                reason: SyncServerFailureReason::Network,
                message: "disconnected".to_owned(),
            },
            now,
            RETRY_RECHECK_INTERVAL,
        )
        .expect("record transient failure");
    let ServerHealth::Unavailable { retry_at, .. } = &actor.servers[0].health else {
        panic!("the first server is unavailable");
    };
    let retry_at = *retry_at;

    actor.begin_cycle(retry_at);

    assert!(actor.servers[0].list_due());
    assert!(!actor.servers[1].list_due());

    assert!(actor.prepare_list().is_some());
    assert!(matches!(
        actor.servers[0].health,
        ServerHealth::Unavailable { .. }
    ));
}

async fn assert_shutdown_drops_concurrent_network_requests() {
    let servers = (0..6)
        .map(|index| ConfiguredServer::new(format!("https://server-{index}.example")))
        .collect::<Vec<_>>();
    let transport = PendingTransport::default();
    let document = temporary_document(ActorId::from([6_u8; 16]))
        .await
        .expect("open test document");
    let actor = test_actor(document, servers, [26_u8; 32], transport.clone()).await;
    let (sender, receiver) = mpsc::unbounded();
    let (summary_request, summary) = oneshot::channel();
    let (shutdown, stopped) = oneshot::channel();
    sender
        .unbounded_send(Message::Tick { generation: None })
        .expect("start actor cycle");
    sender
        .unbounded_send(Message::Summary(summary_request))
        .expect("request actor summary");
    sender
        .unbounded_send(Message::Shutdown(shutdown))
        .expect("request actor shutdown");

    actor.run(receiver).await;
    assert!(matches!(
        summary.await.expect("actor should return a summary"),
        SyncSummary::Checking
    ));
    stopped.await.expect("actor should confirm shutdown");

    assert_eq!(transport.requests.borrow().len(), MAX_CONCURRENT_REQUESTS);
    assert_eq!(transport.dropped_requests.get(), MAX_CONCURRENT_REQUESTS);
}

async fn assert_wallet_replacement_drops_old_requests_before_new_servers_run() {
    let old_servers = [
        ConfiguredServer::new("https://old-a.example".to_owned()),
        ConfiguredServer::new("https://old-b.example".to_owned()),
    ];
    let old_ids = old_servers
        .iter()
        .map(|server| server.id)
        .collect::<BTreeSet<_>>();
    let old_transport = PendingTransport::default();
    let old_document = temporary_document(ActorId::from([7_u8; 16]))
        .await
        .expect("open old wallet document");
    let old_actor = test_actor(
        old_document,
        old_servers.to_vec(),
        [27_u8; 32],
        old_transport.clone(),
    )
    .await;
    let (sender, receiver) = mpsc::unbounded();
    let (shutdown, stopped) = oneshot::channel();
    sender
        .unbounded_send(Message::Tick { generation: None })
        .expect("start old wallet cycle");
    sender
        .unbounded_send(Message::LogChanged)
        .expect("refresh old wallet inventory");
    sender
        .unbounded_send(Message::Shutdown(shutdown))
        .expect("stop old wallet actor");

    old_actor.run(receiver).await;
    stopped.await.expect("old actor should confirm shutdown");
    assert_eq!(old_transport.dropped_requests.get(), old_servers.len());

    let new_key = [28_u8; 32];
    let new_document = temporary_document(ActorId::from([8_u8; 16]))
        .await
        .expect("open replacement wallet document");
    new_document
        .change(|document| {
            document
                .put(ROOT, "replacement", "change")
                .map_err(Into::into)
        })
        .await
        .expect("write replacement wallet change");
    let new_inventory = inventory(
        &new_document.log_records().expect("read replacement log"),
        &new_key,
    )
    .expect("build replacement inventory");
    let new_blob = *new_inventory
        .blobs
        .keys()
        .next()
        .expect("one replacement blob");
    let new_server = ConfiguredServer::new("https://new.example".to_owned());
    let new_transport = FakeTransport::default();
    new_transport.list(new_server.id, Ok("[]".to_owned()));
    new_transport.upload(new_server.id, new_blob, Ok(()));
    let mut new_actor = test_actor(
        new_document,
        vec![new_server.clone()],
        new_key,
        new_transport.clone(),
    )
    .await;

    new_actor
        .drive_cycle()
        .await
        .expect("drive replacement wallet cycle");

    assert!(new_transport
        .requests()
        .iter()
        .all(|request| request.server_id() == new_server.id));
    assert!(new_transport
        .requests()
        .iter()
        .all(|request| !old_ids.contains(&request.server_id())));
}

async fn assert_the_actor_keeps_a_healthy_server_moving_while_another_is_down() {
    let key = [20_u8; 32];
    let document = temporary_document(ActorId::from([1_u8; 16]))
        .await
        .expect("open test document");
    document
        .change(|document| document.put(ROOT, "local", "change").map_err(Into::into))
        .await
        .expect("write local change");
    let local = inventory(&document.log_records().expect("read local log"), &key)
        .expect("build local inventory");
    let blob_id = *local.blobs.keys().next().expect("one local blob");
    let unavailable = ConfiguredServer::new("https://unavailable.example".to_owned());
    let healthy = ConfiguredServer::new("https://healthy.example".to_owned());
    let transport = FakeTransport::default();
    transport.list(
        unavailable.id,
        Err(TransportFailure::new(
            SyncServerFailureReason::Timeout,
            "the first server timed out",
        )),
    );
    transport.list(healthy.id, Ok("[]".to_owned()));
    transport.upload(healthy.id, blob_id, Ok(()));

    let mut actor = test_actor(
        document,
        vec![unavailable.clone(), healthy.clone()],
        key,
        transport.clone(),
    )
    .await;
    actor.drive_cycle().await.expect("drive sync cycle");

    assert!(matches!(
        actor
            .servers
            .iter()
            .find(|server| server.configured.id == unavailable.id)
            .expect("unavailable server")
            .health,
        ServerHealth::Unavailable { .. }
    ));
    assert!(matches!(
        actor
            .servers
            .iter()
            .find(|server| server.configured.id == healthy.id)
            .expect("healthy server")
            .health,
        ServerHealth::Healthy { .. }
    ));
    assert!(transport.requests().iter().any(|request| matches!(
        request,
        NetworkRequest::Upload { server_id, blob_id: uploaded, .. }
            if *server_id == healthy.id && *uploaded == blob_id
    )));
    let summary = actor.configured_summary().expect("summarize actor state");
    let replicas = &summary
        .rows
        .iter()
        .find(|row| row.blob_id == format_blob_id(&blob_id))
        .expect("summarized local blob")
        .replicas;
    assert_eq!(replicas.confirmed_targets, 1);
    assert_eq!(replicas.configured_targets, 2);
    assert_eq!(replicas.unconfirmed_targets, 1);
}

async fn assert_a_rejected_upload_is_not_retried_as_a_transient_outage() {
    let key = [29_u8; 32];
    let document = temporary_document(ActorId::from([9_u8; 16]))
        .await
        .expect("open test document");
    document
        .change(|document| document.put(ROOT, "local", "change").map_err(Into::into))
        .await
        .expect("write local change");
    let local = inventory(&document.log_records().expect("read local log"), &key)
        .expect("build local inventory");
    let blob_id = *local.blobs.keys().next().expect("one local blob");
    let server = ConfiguredServer::new("https://rejecting.example".to_owned());
    let transport = FakeTransport::default();
    transport.list(server.id, Ok("[]".to_owned()));
    transport.upload(
        server.id,
        blob_id,
        Err(TransportFailure::new(
            SyncServerFailureReason::Http { status: 401 },
            "the server rejected the signature",
        )),
    );
    let mut actor = test_actor(document, vec![server], key, transport).await;

    actor.drive_cycle().await.expect("drive sync cycle");

    assert!(matches!(
        actor.servers[0].health,
        ServerHealth::Untrusted {
            failure: SyncServerFailure {
                reason: SyncServerFailureReason::Http { status: 401 },
                ..
            },
            ..
        }
    ));
}

async fn assert_upload_refusals_keep_reads_active(status: u16, another_device: bool) {
    let key = [31_u8; 32];
    let document = temporary_document(ActorId::from([10_u8; 16]))
        .await
        .unwrap();
    document
        .change(|document| document.put(ROOT, "local", "change").map_err(Into::into))
        .await
        .unwrap();
    let local = inventory(&document.log_records().unwrap(), &key).unwrap();
    let blob_id = *local.blobs.keys().next().unwrap();
    let server = ConfiguredServer::new("https://whitelist.example".to_owned());
    let transport = FakeTransport::default();
    transport.list(server.id, Ok("[]".to_owned()));
    transport.upload(
        server.id,
        blob_id,
        Err(TransportFailure::new(
            SyncServerFailureReason::Http { status },
            "not whitelisted",
        )),
    );
    let mut actor = test_actor(document, vec![server.clone()], key, transport.clone()).await;
    let before = Instant::now();
    actor.drive_cycle().await.unwrap();
    assert_eq!(
        actor.configured_summary().unwrap().servers[0].whitelist_pending,
        status == 403
    );
    assert_eq!(
        actor.configured_summary().unwrap().servers[0].quota_exceeded,
        status == 413
    );
    let UploadState::Paused {
        until: retry_at, ..
    } = actor.servers[0].uploads
    else {
        panic!("the upload is paused");
    };
    assert!(retry_at >= before + SYNC_INTERVAL);
    assert!(actor.next_request().unwrap().is_none());
    assert!(matches!(
        actor.servers[0].health,
        ServerHealth::Healthy { .. }
    ));

    let remote_id = [99_u8; 32];
    actor
        .finish_list(server.id, &list_json(&[(remote_id, 10, 12)]), before)
        .unwrap();
    assert!(
        matches!(actor.next_request().unwrap(), Some(NetworkRequest::Download { blob_id, .. }) if blob_id == remote_id)
    );
    actor.downloading.clear();

    if another_device {
        let size = local.blobs[&blob_id].encrypted.len() as u64;
        actor
            .finish_list(server.id, &list_json(&[(blob_id, 10, size)]), retry_at)
            .unwrap();
        let summary = actor.configured_summary().unwrap();
        assert!(!summary.servers[0].whitelist_pending);
        assert!(!summary.servers[0].quota_exceeded);
        assert!(actor.next_request().unwrap().is_none());
        assert_eq!(summary.rows[0].replicas.confirmed_targets, 1);
        return;
    }
    let first_list_at = retry_at - Duration::from_millis(1);
    actor.servers[0].schedule_list_at(first_list_at);
    actor.begin_cycle(first_list_at);
    let list = actor.next_request().unwrap().unwrap();
    assert!(matches!(list, NetworkRequest::List { .. }));
    actor
        .handle_completion(
            NetworkCompletion {
                request: list,
                result: Ok(NetworkOutput::List("[]".to_owned())),
            },
            first_list_at,
        )
        .await
        .unwrap();
    assert_eq!(
        actor.configured_summary().unwrap().servers[0].whitelist_pending,
        status == 403
    );
    assert_eq!(
        actor.configured_summary().unwrap().servers[0].quota_exceeded,
        status == 413
    );
    assert!(actor.next_request().unwrap().is_none());
    assert_eq!(
        actor.next_tick_delay(first_list_at),
        retry_at.saturating_duration_since(first_list_at)
    );
    actor.begin_cycle(retry_at);
    let upload = actor.next_request().unwrap().unwrap();
    assert!(matches!(upload, NetworkRequest::Upload { .. }));
    actor
        .handle_completion(
            NetworkCompletion {
                request: upload,
                result: Ok(NetworkOutput::Upload),
            },
            retry_at,
        )
        .await
        .unwrap();
    let summary = actor.configured_summary().unwrap();
    assert!(!summary.servers[0].whitelist_pending);
    assert!(!summary.servers[0].quota_exceeded);
    assert_eq!(summary.rows[0].replicas.confirmed_targets, 1);
}

async fn assert_the_actor_fails_over_one_download_and_fans_it_out() {
    let key = [21_u8; 32];
    let change = change_bytes(8, "remote change");
    let encrypted = encrypt(&key, &change).expect("encrypt remote change");
    let blob_id = blob_id(&encrypted);
    let size = u64::try_from(encrypted.len()).expect("test blob size");
    let preferred = ConfiguredServer::new("https://preferred.example".to_owned());
    let alternate = ConfiguredServer::new("https://alternate.example".to_owned());
    let replica = ConfiguredServer::new("https://replica.example".to_owned());
    let transport = FakeTransport::default();
    let listed = list_json(&[(blob_id, 10, size)]);
    transport.list(preferred.id, Ok(listed.clone()));
    transport.list(alternate.id, Ok(listed));
    transport.list(replica.id, Ok("[]".to_owned()));
    transport.download(
        preferred.id,
        blob_id,
        Err(TransportFailure::new(
            SyncServerFailureReason::Network,
            "the preferred source disconnected",
        )),
    );
    transport.download(alternate.id, blob_id, Ok(encrypted));
    transport.upload(replica.id, blob_id, Ok(()));
    let document = temporary_document(ActorId::from([2_u8; 16]))
        .await
        .expect("open target document");
    let mut actor = test_actor(
        document,
        vec![preferred.clone(), alternate.clone(), replica.clone()],
        key,
        transport.clone(),
    )
    .await;

    actor.drive_cycle().await.expect("drive sync cycle");

    assert_eq!(actor.inventory.blobs[&blob_id].created_at_ms, 10);
    let requests = transport.requests();
    let downloads = requests
        .iter()
        .filter_map(|request| match request {
            NetworkRequest::Download {
                server_id,
                blob_id: fetched,
                ..
            } if *fetched == blob_id => Some(*server_id),
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(downloads, vec![preferred.id, alternate.id]);
    assert!(requests.iter().any(|request| matches!(
        request,
        NetworkRequest::Upload { server_id, blob_id: uploaded, .. }
            if *server_id == replica.id && *uploaded == blob_id
    )));
}

async fn assert_a_repeated_list_fetch_contradiction_makes_only_that_server_untrusted() {
    let key = [23_u8; 32];
    let encrypted =
        encrypt(&key, &change_bytes(9, "listed but missing")).expect("encrypt remote change");
    let blob_id = blob_id(&encrypted);
    let size = u64::try_from(encrypted.len()).expect("test blob size");
    let server = ConfiguredServer::new("https://contradictory.example".to_owned());
    let transport = FakeTransport::default();
    let listed = list_json(&[(blob_id, 10, size)]);
    transport.list(server.id, Ok(listed.clone()));
    transport.download(
        server.id,
        blob_id,
        Err(TransportFailure::new(
            SyncServerFailureReason::Http { status: 404 },
            "first missing response",
        )),
    );
    transport.list(server.id, Ok(listed));
    transport.download(
        server.id,
        blob_id,
        Err(TransportFailure::new(
            SyncServerFailureReason::Http { status: 404 },
            "second missing response",
        )),
    );
    let document = temporary_document(ActorId::from([4_u8; 16]))
        .await
        .expect("open test document");
    let mut actor = test_actor(document, vec![server], key, transport).await;

    actor.drive_cycle().await.expect("drive sync cycle");

    assert!(matches!(
        actor.servers[0].health,
        ServerHealth::Untrusted {
            failure: SyncServerFailure {
                reason: SyncServerFailureReason::ListedBlobMissing,
                ..
            },
            ..
        }
    ));
    assert!(!actor.inventory.blobs.contains_key(&blob_id));
}

async fn assert_a_wrong_body_is_source_specific_and_never_becomes_a_global_skip() {
    let key = [24_u8; 32];
    let expected = encrypt(&key, &change_bytes(10, "expected")).expect("encrypt expected change");
    let wrong = encrypt(&key, &change_bytes(11, "wrong")).expect("encrypt wrong change");
    let blob_id = blob_id(&expected);
    let server = ConfiguredServer::new("https://wrong-body.example".to_owned());
    let transport = FakeTransport::default();
    transport.list(
        server.id,
        Ok(list_json(&[(
            blob_id,
            10,
            u64::try_from(expected.len()).expect("test blob size"),
        )])),
    );
    transport.download(server.id, blob_id, Ok(wrong));
    let document = temporary_document(ActorId::from([5_u8; 16]))
        .await
        .expect("open test document");
    let mut actor = test_actor(document, vec![server], key, transport).await;

    actor.drive_cycle().await.expect("drive sync cycle");

    assert!(matches!(
        actor.servers[0].health,
        ServerHealth::Untrusted {
            failure: SyncServerFailure {
                reason: SyncServerFailureReason::Integrity,
                ..
            },
            ..
        }
    ));
    assert!(!actor.inventory.skipped.contains(&blob_id));
}

async fn assert_the_actor_bounds_global_and_per_server_requests() {
    let servers = (0..6)
        .map(|index| ConfiguredServer::new(format!("https://server-{index}.example")))
        .collect::<Vec<_>>();
    let transport = PendingTransport::default();
    let document = temporary_document(ActorId::from([3_u8; 16]))
        .await
        .expect("open test document");
    let mut actor = test_actor(document, servers, [22_u8; 32], transport.clone()).await;
    actor.begin_cycle(Instant::now());
    let mut pending = FuturesUnordered::new();

    actor
        .fill_requests(&mut pending)
        .expect("schedule bounded requests");

    assert_eq!(pending.len(), MAX_CONCURRENT_REQUESTS);
    let requests = transport.requests.borrow();
    assert_eq!(requests.len(), MAX_CONCURRENT_REQUESTS);
    assert_eq!(
        requests
            .iter()
            .map(NetworkRequest::server_id)
            .collect::<BTreeSet<_>>()
            .len(),
        MAX_CONCURRENT_REQUESTS
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn summary_covers_every_transfer_status_and_reports_skips() {
    let key = [8_u8; 32];
    let server = test_server(1);
    let pending_upload = change_bytes(1, "pending upload");
    let uploading = change_bytes(2, "uploading");
    let uploaded = change_bytes(3, "uploaded");
    let downloaded = change_bytes(4, "downloaded");
    let pending_download = change_bytes(5, "pending download");
    let downloading = change_bytes(6, "downloading");
    let skipped = blob_id(&encrypt(&key, &change_bytes(7, "skipped")).expect("encrypt skip"));
    let records = vec![
        stored_change(0, 10, true, pending_upload.clone()),
        stored_change(20, 20, true, uploading.clone()),
        stored_change(40, 30, true, uploaded.clone()),
        stored_change(60, 40, false, downloaded.clone()),
        StoredRecord {
            id: 80,
            record: Record::SkippedBlob { blob_id: skipped },
        },
    ];
    let pending_upload = encrypted_id(&key, &pending_upload);
    let uploading = encrypted_id(&key, &uploading);
    let uploaded = encrypted_id(&key, &uploaded);
    let downloaded = encrypted_id(&key, &downloaded);
    let pending_download = encrypted_id(&key, &pending_download);
    let downloading = encrypted_id(&key, &downloading);
    let listed = remote_inventories(
        server,
        [
            (uploaded, listed_blob(uploaded, 30, 300)),
            (downloaded, listed_blob(downloaded, 40, 400)),
            (pending_download, listed_blob(pending_download, 50, 500)),
            (downloading, listed_blob(downloading, 60, 600)),
            (skipped, listed_blob(skipped, 70, 700)),
        ],
    );
    let local_inventory = inventory(&records, &key).expect("build local inventory");
    let servers = [healthy_server(server, listed[&server].clone(), 100)];
    let summary = configured_summary(
        &local_inventory,
        &servers,
        &BTreeSet::new(),
        &BTreeMap::from([(downloading, server)]),
        &BTreeSet::from([(server, uploading)]),
        Instant::now(),
    )
    .expect("summarize inventory");

    assert_eq!(summary.startup.confirmed_targets, 1);
    assert_eq!(summary.rows.len(), 7);
    let rows = summary
        .rows
        .iter()
        .map(|row| (row.blob_id.clone(), row))
        .collect::<BTreeMap<_, _>>();
    assert!(matches!(
        rows[&format_blob_id(&pending_download)].local,
        SyncLocalState::Missing { source_count: 1 }
    ));
    assert!(matches!(
        rows[&format_blob_id(&downloading)].local,
        SyncLocalState::Downloading {
            source_count: 1,
            ..
        }
    ));
    assert!(matches!(
        rows[&format_blob_id(&downloaded)].local,
        SyncLocalState::Applied {
            authored_here: false,
            received_remotely: true,
        }
    ));
    assert_eq!(
        rows[&format_blob_id(&pending_upload)]
            .replicas
            .missing_targets,
        1
    );
    assert_eq!(
        rows[&format_blob_id(&uploading)].replicas.uploading_targets,
        1
    );
    assert_eq!(
        rows[&format_blob_id(&uploaded)].replicas.confirmed_targets,
        1
    );
    assert!(matches!(
        rows[&format_blob_id(&skipped)].local,
        SyncLocalState::Skipped
    ));
    assert!(summary
        .rows
        .windows(2)
        .all(|rows| rows[0].created_at_ms >= rows[1].created_at_ms));
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn summary_includes_more_than_one_hundred_changes() {
    const ROW_COUNT: usize = 101;

    let key = [31_u8; 32];
    let records = (0..ROW_COUNT)
        .map(|index| {
            let actor = u8::try_from(index).expect("test actor should fit in one byte");
            let timestamp = i64::try_from(index).expect("test timestamp should fit in i64");
            stored_change(
                timestamp,
                timestamp,
                true,
                change_bytes(actor, &format!("change {index}")),
            )
        })
        .collect::<Vec<_>>();
    let inventory = inventory(&records, &key).expect("build large local inventory");
    let server = healthy_server(test_server(1), BTreeMap::new(), 100);

    let summary = configured_summary(
        &inventory,
        &[server],
        &BTreeSet::new(),
        &BTreeMap::new(),
        &BTreeSet::new(),
        Instant::now(),
    )
    .expect("summarize every local change");

    assert_eq!(summary.rows.len(), ROW_COUNT);
    assert_eq!(summary.rows[0].created_at_ms, 100);
    assert_eq!(summary.rows[ROW_COUNT - 1].created_at_ms, 0);
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn an_unavailable_target_makes_replica_confirmation_unknown() {
    let key = [25_u8; 32];
    let bytes = change_bytes(1, "replicate everywhere");
    let inventory = inventory(&[stored_change(0, 10, true, bytes.clone())], &key)
        .expect("build local inventory");
    let blob_id = encrypted_id(&key, &bytes);
    let encrypted_size =
        u64::try_from(inventory.blobs[&blob_id].encrypted.len()).expect("test encrypted size");
    let listed = BTreeMap::from([(blob_id, listed_blob(blob_id, 11, encrypted_size))]);
    let confirmed = healthy_server(test_server(1), listed.clone(), 100);
    let missing = healthy_server(test_server(2), BTreeMap::new(), 100);
    let now = Instant::now();
    let mut unavailable = healthy_server(test_server(3), listed, 90);
    unavailable
        .record_unavailable(
            SyncServerFailure {
                reason: SyncServerFailureReason::Timeout,
                message: "request timed out".to_owned(),
            },
            now,
            RETRY_RECHECK_INTERVAL,
        )
        .expect("record unavailable target");

    let summary = configured_summary(
        &inventory,
        &[confirmed, missing, unavailable],
        &BTreeSet::from([blob_id]),
        &BTreeMap::new(),
        &BTreeSet::new(),
        now,
    )
    .expect("summarize degraded replication");

    assert_eq!(
        summary.rows[0].replicas,
        SyncReplicaCoverage {
            confirmed_targets: 1,
            configured_targets: 3,
            missing_targets: 1,
            uploading_targets: 0,
            unconfirmed_targets: 1,
        }
    );
    assert_eq!(summary.startup.confirmed_targets, 1);
    assert_eq!(summary.startup.missing_targets, 1);
    assert_eq!(summary.startup.unconfirmed_targets, 1);
    assert!(matches!(
        summary.rows[0].servers[2].state,
        SyncReplicaState::Unavailable
    ));
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn a_downloaded_blob_remains_applied_while_another_replica_uploads() {
    let key = [26_u8; 32];
    let bytes = change_bytes(1, "downloaded then fanned out");
    let inventory = inventory(&[stored_change(0, 10, false, bytes.clone())], &key)
        .expect("build downloaded inventory");
    let blob_id = encrypted_id(&key, &bytes);
    let encrypted_size =
        u64::try_from(inventory.blobs[&blob_id].encrypted.len()).expect("test encrypted size");
    let source = test_server(1);
    let replica = test_server(2);
    let servers = [
        healthy_server(
            source,
            BTreeMap::from([(blob_id, listed_blob(blob_id, 11, encrypted_size))]),
            100,
        ),
        healthy_server(replica, BTreeMap::new(), 100),
    ];

    let summary = configured_summary(
        &inventory,
        &servers,
        &BTreeSet::new(),
        &BTreeMap::new(),
        &BTreeSet::from([(replica, blob_id)]),
        Instant::now(),
    )
    .expect("summarize downloaded blob fanout");

    assert!(matches!(
        summary.rows[0].local,
        SyncLocalState::Applied {
            authored_here: false,
            received_remotely: true,
        }
    ));
    assert_eq!(summary.rows[0].replicas.confirmed_targets, 1);
    assert_eq!(summary.rows[0].replicas.uploading_targets, 1);
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn pending_uploads_are_the_local_blobs_that_each_server_lacks() {
    let key = [14_u8; 32];
    let first = change_bytes(1, "first local");
    let second = change_bytes(2, "second local");
    let first_id = encrypted_id(&key, &first);
    let second_id = encrypted_id(&key, &second);
    let remote_id = encrypted_id(&key, &change_bytes(3, "remote"));
    let [one, two, three] = [test_server(1), test_server(2), test_server(3)];
    let listing = |blobs: &[BlobId]| {
        blobs
            .iter()
            .map(|blob_id| (*blob_id, listed_blob(*blob_id, 10, 40)))
            .collect::<RemoteInventory>()
    };
    let authored = vec![
        stored_change(0, 10, true, first.clone()),
        stored_change(20, 20, true, second.clone()),
    ];
    let per_server = BTreeMap::from([(one, listing(&[first_id])), (two, listing(&[second_id]))]);
    let downloaded = vec![stored_change(0, 10, false, first.clone())];
    let fanout = BTreeMap::from([
        (one, listing(&[first_id])),
        (two, listing(&[])),
        (three, listing(&[])),
    ]);
    let lost = BTreeMap::from([(one, listing(&[]))]);
    let duplicate = vec![
        stored_change(0, 10, true, first.clone()),
        stored_change(100, 20, false, first.clone()),
    ];

    let cases = [
        (
            "a behind device",
            vec![stored_change(0, 10, true, first.clone())],
            BTreeMap::from([(one, listing(&[first_id, remote_id]))]),
            one,
            vec![],
        ),
        (
            "per server, first",
            authored.clone(),
            per_server.clone(),
            one,
            vec![second_id],
        ),
        (
            "per server, second",
            authored,
            per_server,
            two,
            vec![first_id],
        ),
        (
            "download source",
            downloaded.clone(),
            fanout.clone(),
            one,
            vec![],
        ),
        (
            "missing replica two",
            downloaded.clone(),
            fanout.clone(),
            two,
            vec![first_id],
        ),
        (
            "missing replica three",
            downloaded,
            fanout,
            three,
            vec![first_id],
        ),
        (
            "a server lost the blob",
            vec![stored_change(0, 10, true, first.clone())],
            lost.clone(),
            one,
            vec![first_id],
        ),
        ("an identical change", duplicate, lost, one, vec![first_id]),
    ];
    for (case, records, listed, target, expected) in cases {
        let inventory = inventory(&records, &key).expect("build local inventory");
        assert_eq!(
            pending_uploads(target, &listed, &inventory).expect("upload difference"),
            expected,
            "{case}"
        );
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn pending_downloads_are_the_listed_blobs_that_are_neither_held_nor_skipped() {
    let key = [9_u8; 32];
    let local = change_bytes(1, "local");
    let local_id = encrypted_id(&key, &local);
    let first_remote = encrypted_id(&key, &change_bytes(2, "first remote"));
    let second_remote = encrypted_id(&key, &change_bytes(3, "second remote"));
    let skipped = encrypted_id(&[11_u8; 32], &change_bytes(4, "another document"));
    let [one, two] = [test_server(1), test_server(2)];

    let cases = [
        (
            "a behind device",
            vec![stored_change(0, 10, true, local)],
            BTreeMap::from([(
                one,
                BTreeMap::from([
                    (local_id, listed_blob(local_id, 10, 50)),
                    (first_remote, listed_blob(first_remote, 20, 60)),
                ]),
            )]),
            BTreeSet::from([first_remote]),
        ),
        (
            "the union of the servers",
            vec![],
            BTreeMap::from([
                (
                    one,
                    BTreeMap::from([(first_remote, listed_blob(first_remote, 10, 40))]),
                ),
                (
                    two,
                    BTreeMap::from([(second_remote, listed_blob(second_remote, 20, 50))]),
                ),
            ]),
            BTreeSet::from([first_remote, second_remote]),
        ),
        (
            "a skipped blob",
            vec![StoredRecord {
                id: 0,
                record: Record::SkippedBlob { blob_id: skipped },
            }],
            remote_inventories(one, [(skipped, listed_blob(skipped, 20, 60))]),
            BTreeSet::new(),
        ),
    ];
    for (case, records, listed, expected) in cases {
        let inventory = inventory(&records, &key).expect("build local inventory");
        let downloads = pending_downloads(&listed, &inventory).expect("download difference");
        assert_eq!(
            downloads.into_iter().collect::<BTreeSet<_>>(),
            expected,
            "{case}"
        );
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn server_listings_combine_without_losing_per_server_facts() {
    let blob_id = [8_u8; 32];
    let [one, two, three] = [test_server(1), test_server(2), test_server(3)];

    let one_of_three = BTreeMap::from([
        (
            one,
            BTreeMap::from([(blob_id, listed_blob(blob_id, 10, 40))]),
        ),
        (two, BTreeMap::new()),
        (three, BTreeMap::new()),
    ]);
    assert_eq!(
        replica_coverage(blob_id, &one_of_three),
        ReplicaCoverage {
            confirmed: 1,
            configured: 3,
        }
    );
    assert_eq!(download_sources(blob_id, &one_of_three), vec![one]);

    let two_timestamps = BTreeMap::from([
        (
            one,
            BTreeMap::from([(blob_id, listed_blob(blob_id, 10, 40))]),
        ),
        (
            two,
            BTreeMap::from([(blob_id, listed_blob(blob_id, 90, 40))]),
        ),
    ]);
    assert_eq!(download_sources(blob_id, &two_timestamps), vec![one, two]);
    let remote = remote_blobs(&two_timestamps).expect("combine server inventories");
    assert_eq!(remote[&blob_id].sources[&one].created_at_ms, 10);
    assert_eq!(remote[&blob_id].sources[&two].created_at_ms, 90);

    let two_sizes = BTreeMap::from([
        (
            one,
            BTreeMap::from([(blob_id, listed_blob(blob_id, 10, 40))]),
        ),
        (
            two,
            BTreeMap::from([(blob_id, listed_blob(blob_id, 20, 41))]),
        ),
    ]);
    let error = remote_blobs(&two_sizes).expect_err("different sizes must not be resolved");
    assert!(error.to_string().contains("disagree on the encrypted size"));
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn a_skip_is_global_only_after_the_exact_body_is_verified() {
    let wallet_key = [16_u8; 32];
    let other_key = [17_u8; 32];
    let change = change_bytes(1, "another wallet");
    let local_encrypted = encrypt(&wallet_key, &change).expect("encrypt local change");
    let DownloadedBlob::Change(decoded) =
        decode_download(&wallet_key, blob_id(&local_encrypted), &local_encrypted)
            .expect("decode local change")
    else {
        panic!("a local change must decrypt")
    };
    assert_eq!(decoded, change);

    let encrypted = encrypt(&other_key, &change_bytes(2, "another wallet"))
        .expect("encrypt another wallet's change");
    let expected = blob_id(&encrypted);
    let mut wrong_body = encrypted.clone();
    wrong_body[NONCE_LEN] ^= 1;

    assert!(decode_download(&wallet_key, expected, &wrong_body).is_err());
    assert!(matches!(
        decode_download(&wallet_key, expected, &encrypted).expect("verify exact body"),
        DownloadedBlob::AddressedElsewhere
    ));
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn listed_blob_ids_are_strict_lowercase_content_addresses() {
    let blob_id = [0xab; 32];
    let encoded = format_blob_id(&blob_id);
    let listed = parse_list(&format!(
        r#"[{{"blob_id":"{encoded}","size":42,"created_at_ms":7}}]"#
    ))
    .expect("parse valid list");

    assert_eq!(listed[&blob_id], listed_blob(blob_id, 7, 42));
    assert!(parse_list(&format!(
        r#"[{{"blob_id":"{}","size":42,"created_at_ms":7}}]"#,
        encoded.to_uppercase()
    ))
    .is_err());
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn network_keys_are_separate_and_ciphertext_is_opaque() {
    let seed = [42_u8; 64];
    let mainnet = derive_key(&seed, Network::Bitcoin);
    let testnet = derive_key(&seed, Network::Testnet);
    assert_ne!(mainnet, testnet);
    let change = change_bytes(1, "change");
    let encrypted = encrypt(&mainnet, &change).expect("encrypt");
    assert_eq!(decrypt(&mainnet, &encrypted).expect("decrypt"), change);
    assert!(decrypt(&testnet, &encrypted).is_err());
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn one_change_has_one_ciphertext_and_blob_id() {
    let key = [7_u8; 32];
    let change = change_bytes(1, "same");
    let first = encrypt(&key, &change).expect("encrypt first copy");
    let second = encrypt(&key, &change).expect("encrypt second copy");

    assert_eq!(first, second);
    assert_eq!(blob_id(&first), blob_id(&second));
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn distinct_changes_have_distinct_nonces_and_blob_ids() {
    let key = [7_u8; 32];
    let first = encrypt(&key, &change_bytes(1, "first")).expect("encrypt first change");
    let second = encrypt(&key, &change_bytes(2, "second")).expect("encrypt second change");

    assert_ne!(&first[..NONCE_LEN], &second[..NONCE_LEN]);
    assert_ne!(blob_id(&first), blob_id(&second));
}

fn change_bytes(actor: u8, value: &str) -> Vec<u8> {
    let mut document = AutoCommit::new().with_actor(ActorId::from([actor; 16]));
    document
        .put(ROOT, "value", value)
        .expect("write test change");
    document.commit();
    document
        .get_last_local_change()
        .expect("read test change")
        .raw_bytes()
        .to_vec()
}

fn stored_change(id: i64, created_at_ms: i64, ours: bool, bytes: Vec<u8>) -> StoredRecord {
    StoredRecord {
        id,
        record: Record::Change(ChangeRecord {
            created_at_ms,
            ours,
            bytes,
        }),
    }
}

fn listed_blob(blob_id: BlobId, created_at_ms: i64, size_bytes: u64) -> ListedBlob {
    ListedBlob {
        blob_id,
        created_at_ms,
        size_bytes,
    }
}

fn test_server(value: u8) -> ServerId {
    ServerId([value; 32])
}

fn healthy_server(id: ServerId, inventory: RemoteInventory, confirmed_at_ms: i64) -> ServerState {
    let mut server = ServerState::new(ConfiguredServer {
        id,
        url: format!("https://{}.example", format_server_id(id)),
    });
    server.record_success(inventory, confirmed_at_ms, Instant::now());
    server
}

fn remote_inventories(
    server_id: ServerId,
    blobs: impl IntoIterator<Item = (BlobId, ListedBlob)>,
) -> RemoteInventories {
    BTreeMap::from([(server_id, blobs.into_iter().collect())])
}

fn list_json(blobs: &[(BlobId, i64, u64)]) -> String {
    serde_json::to_string(
        &blobs
            .iter()
            .map(|(blob_id, created_at_ms, size)| {
                serde_json::json!({
                    "blob_id": format_blob_id(blob_id),
                    "created_at_ms": created_at_ms,
                    "size": size,
                })
            })
            .collect::<Vec<_>>(),
    )
    .expect("serialize fake blob list")
}

fn encrypted_id(key: &[u8; 32], change: &[u8]) -> BlobId {
    blob_id(&encrypt(key, change).expect("encrypt change"))
}

mod browser_tests {
    use super::*;

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn a_retry_tick_only_relists_the_server_that_is_due() {
        moksha_test_storage::install();
        assert_a_retry_tick_only_relists_the_server_that_is_due().await;
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn shutdown_drops_concurrent_network_requests() {
        moksha_test_storage::install();
        assert_shutdown_drops_concurrent_network_requests().await;
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn wallet_replacement_drops_old_requests_before_new_servers_run() {
        moksha_test_storage::install();
        assert_wallet_replacement_drops_old_requests_before_new_servers_run().await;
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn the_actor_keeps_a_healthy_server_moving_while_another_is_down() {
        moksha_test_storage::install();
        assert_the_actor_keeps_a_healthy_server_moving_while_another_is_down().await;
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn a_rejected_upload_is_not_retried_as_a_transient_outage() {
        moksha_test_storage::install();
        assert_a_rejected_upload_is_not_retried_as_a_transient_outage().await;
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn upload_refusals_keep_reads_active_and_clear_after_backup() {
        moksha_test_storage::install();
        for status in [403, 413] {
            for another_device in [false, true] {
                assert_upload_refusals_keep_reads_active(status, another_device).await;
            }
        }
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn the_actor_fails_over_one_download_and_fans_it_out() {
        moksha_test_storage::install();
        assert_the_actor_fails_over_one_download_and_fans_it_out().await;
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn a_repeated_list_fetch_contradiction_makes_only_that_server_untrusted() {
        moksha_test_storage::install();
        assert_a_repeated_list_fetch_contradiction_makes_only_that_server_untrusted().await;
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn a_wrong_body_is_source_specific_and_never_becomes_a_global_skip() {
        moksha_test_storage::install();
        assert_a_wrong_body_is_source_specific_and_never_becomes_a_global_skip().await;
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn the_actor_bounds_global_and_per_server_requests() {
        moksha_test_storage::install();
        assert_the_actor_bounds_global_and_per_server_requests().await;
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn legacy_baseline_records_do_not_grant_startup_replication() {
    let key = [27_u8; 32];
    let bytes = change_bytes(1, "legacy baseline");
    let records = [
        stored_change(0, 10, true, bytes),
        StoredRecord {
            id: 20,
            record: Record::Baseline,
        },
    ];
    let inventory = inventory(&records, &key).expect("build legacy inventory");
    let cutoff = inventory.blobs.keys().copied().collect();
    let servers = [healthy_server(test_server(1), BTreeMap::new(), 100)];

    let summary = configured_summary(
        &inventory,
        &servers,
        &cutoff,
        &BTreeMap::new(),
        &BTreeSet::new(),
        Instant::now(),
    )
    .expect("summarize legacy baseline");

    assert_eq!(summary.startup.confirmed_targets, 0);
    assert_eq!(summary.startup.missing_targets, 1);
    assert_eq!(summary.servers[0].startup, SyncStartupTargetState::Missing);
}
