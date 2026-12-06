use super::{
    crypto::{blob_id, encrypt},
    format_blob_id, format_server_id,
    inventory::{inventory, ListedBlob, RemoteInventories, RemoteInventory},
    server::{ConfiguredServer, ServerHealth, ServerState, UploadState},
    transport::{NetworkOutput, NetworkRequest, SyncTransport, TransportFailure},
    Activity, BlobId, Message, NetworkCompletion, ServerId, SyncActor, SyncSettings,
    MAX_CONCURRENT_REQUESTS, RETRY_RECHECK_INTERVAL, SYNC_INTERVAL,
};
use anyhow::Result;
use automerge::{transaction::Transactable, ActorId, AutoCommit, ReadDoc, ROOT};
use futures::{
    channel::{mpsc, oneshot},
    future::LocalBoxFuture,
    stream::FuturesUnordered,
    FutureExt,
};
use libp2p::identity;
use moksha_protocol::{
    Emitter, EngineEvent, SyncServerFailure, SyncServerFailureReason, SyncSummary,
};
use moksha_store::{
    document::Document,
    log::{ChangeRecord, Record, StoredRecord},
};
use std::{
    cell::{Cell, RefCell},
    collections::{BTreeMap, BTreeSet, VecDeque},
    future,
    rc::Rc,
    time::Duration,
};
use web_time::Instant;

async fn temporary_document(actor: ActorId) -> Result<Document> {
    Ok(Document::open(
        &format!("document-test-{}", uuid::Uuid::new_v4()),
        actor,
        || Ok(()),
    )
    .await?)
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

type Scripted<T> = VecDeque<std::result::Result<T, TransportFailure>>;

#[derive(Default)]
struct FakeTransportState {
    requests: Vec<NetworkRequest>,
    lists: BTreeMap<ServerId, Scripted<String>>,
    uploads: BTreeMap<(ServerId, BlobId), Scripted<()>>,
    downloads: BTreeMap<(ServerId, BlobId), Scripted<Vec<u8>>>,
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
        .unbounded_send(Message::Tick)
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
        .unbounded_send(Message::Tick)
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
        .change_best_effort(|document| {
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
        .change_best_effort(|document| document.put(ROOT, "local", "change").map_err(Into::into))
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
        .change_best_effort(|document| document.put(ROOT, "local", "change").map_err(Into::into))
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
        .change_best_effort(|document| document.put(ROOT, "local", "change").map_err(Into::into))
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

async fn assert_a_refused_storage_write_keeps_a_download_in_memory() {
    let key = [25_u8; 32];
    let encrypted = encrypt(&key, &change_bytes(12, "downloaded")).expect("encrypt remote change");
    let blob_id = blob_id(&encrypted);
    let size = u64::try_from(encrypted.len()).expect("test blob size");
    let server = ConfiguredServer::new("https://refused-storage.example".to_owned());
    let transport = FakeTransport::default();
    transport.list(server.id, Ok(list_json(&[(blob_id, 10, size)])));
    transport.download(server.id, blob_id, Ok(encrypted));
    let document = temporary_document(ActorId::from([6_u8; 16]))
        .await
        .expect("open test document");
    let mut actor = test_actor(document.clone(), vec![server], key, transport).await;
    moksha_test_storage::fail_writes(1);

    actor.drive_cycle().await.expect("drive sync cycle");

    assert!(!matches!(actor.activity, Activity::Failed(_)));
    assert!(actor.inventory.blobs.contains_key(&blob_id));
    assert!(
        !document
            .diagnostics()
            .await
            .expect("read diagnostics")
            .durable
    );
    document
        .read(|document| {
            assert!(document.get(ROOT, "value")?.is_some());
            Ok(())
        })
        .expect("read the downloaded change from memory");

    document
        .ensure_durable()
        .await
        .expect("flush after storage recovered");
    assert!(
        document
            .diagnostics()
            .await
            .expect("read diagnostics")
            .durable
    );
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

pub(super) fn change_bytes(actor: u8, value: &str) -> Vec<u8> {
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

pub(super) fn stored_change(
    id: i64,
    created_at_ms: i64,
    ours: bool,
    bytes: Vec<u8>,
) -> StoredRecord {
    StoredRecord {
        id,
        record: Record::Change(ChangeRecord {
            created_at_ms,
            ours,
            bytes,
        }),
    }
}

pub(super) fn listed_blob(blob_id: BlobId, created_at_ms: i64, size_bytes: u64) -> ListedBlob {
    ListedBlob {
        blob_id,
        created_at_ms,
        size_bytes,
    }
}

pub(super) fn test_server(value: u8) -> ServerId {
    ServerId([value; 32])
}

pub(super) fn healthy_server(
    id: ServerId,
    inventory: RemoteInventory,
    confirmed_at_ms: i64,
) -> ServerState {
    let mut server = ServerState::new(ConfiguredServer {
        id,
        url: format!("https://{}.example", format_server_id(id)),
    });
    server.record_success(inventory, confirmed_at_ms, Instant::now());
    server
}

pub(super) fn remote_inventories(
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

pub(super) fn encrypted_id(key: &[u8; 32], change: &[u8]) -> BlobId {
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
    async fn a_refused_storage_write_keeps_a_download_in_memory() {
        moksha_test_storage::install();
        assert_a_refused_storage_write_keeps_a_download_in_memory().await;
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn the_actor_bounds_global_and_per_server_requests() {
        moksha_test_storage::install();
        assert_the_actor_bounds_global_and_per_server_requests().await;
    }
}
