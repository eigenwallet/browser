use anyhow::{bail, Context, Result};
use bitcoin::Network;
use futures::channel::{mpsc, oneshot};
use futures::{
    future::{Fuse, LocalBoxFuture},
    stream::FuturesUnordered,
    FutureExt, StreamExt,
};
use libp2p::identity;
use moksha_protocol::{
    ConfiguredSyncSummary, Emitter, EngineEvent, SyncServerFailure, SyncServerFailureReason,
    SyncServerUrls, SyncSummary,
};
use moksha_store::document::Document;
use std::{
    collections::{BTreeMap, BTreeSet},
    time::Duration,
};
use web_time::Instant;

use std::rc::Rc;

mod crypto;
mod inventory;
mod server;
mod summary;
mod transport;

use crypto::{decode_download, derive_key, DownloadedBlob};
use inventory::{
    inventory, parse_list, pending_downloads, pending_uploads, remote_blobs, Inventory, ListedBlob,
    RemoteInventories,
};
use server::{ConfiguredServer, ServerHealth, ServerState, UploadRefusal, UploadState};
use summary::configured_summary;
use transport::{FetchTransport, NetworkOutput, NetworkRequest, SyncTransport, TransportFailure};

const MAX_CONCURRENT_REQUESTS: usize = 4;
const MAX_CONCURRENT_REQUESTS_PER_SERVER: usize = 1;
const RETRY_MAX_ELAPSED: Duration = Duration::from_secs(30);
const RETRY_MAX_INTERVAL: Duration = Duration::from_secs(30);
const RETRY_RECHECK_INTERVAL: Duration = Duration::from_secs(1);
const SYNC_INTERVAL: Duration = Duration::from_secs(30);

type BlobId = [u8; 32];

#[derive(Clone, Copy, Debug, Ord, PartialOrd, Eq, PartialEq)]
struct ServerId([u8; 32]);

fn format_blob_id(blob_id: &BlobId) -> String {
    blob_id.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn now_millis() -> Result<i64> {
    Ok(moksha_time::now_micros() / 1_000)
}

struct NetworkCompletion {
    request: NetworkRequest,
    result: Result<NetworkOutput>,
}

struct SyncSettings {
    key: [u8; 32],
    identity: identity::Keypair,
}

enum Activity {
    Idle,
    Cycling,
    Failed(String),
}

struct SyncActor<E, T> {
    document: Document,
    emitter: E,
    settings: SyncSettings,
    transport: T,
    servers: Vec<ServerState>,
    inventory: Inventory,
    startup_cutoff: BTreeSet<BlobId>,
    downloading: BTreeMap<BlobId, ServerId>,
    uploading: BTreeSet<(ServerId, BlobId)>,
    activity: Activity,
    retry_max_elapsed: Option<Duration>,
    retry_max_interval: Duration,
}

#[derive(Clone)]
pub struct SyncHandle {
    sender: Rc<mpsc::UnboundedSender<Message>>,
}

#[derive(Clone)]
pub enum WalletSync {
    NotConfigured,
    Running(SyncHandle),
}

impl WalletSync {
    pub async fn stop(&self) -> Result<()> {
        match self {
            WalletSync::NotConfigured => Ok(()),
            WalletSync::Running(active) => active.shutdown().await,
        }
    }
}

enum Message {
    Tick,
    LogChanged,
    Summary(oneshot::Sender<SyncSummary>),
    Shutdown(oneshot::Sender<()>),
}

pub fn build_wallet<E: Emitter + 'static>(
    seed: &[u8; 64],
    identity: identity::Keypair,
    sync_servers: SyncServerUrls,
    network: Network,
    document: Document,
    emitter: E,
    previous_stopped: oneshot::Receiver<()>,
) -> Result<WalletSync> {
    let sync_servers = sync_servers.into_urls();
    if sync_servers.is_empty() {
        return Ok(WalletSync::NotConfigured);
    }

    let key = derive_key(seed, network);
    let inventory = inventory(&document.log_records()?, &key)?;
    let startup_cutoff = inventory.blobs.keys().copied().collect();
    let (sender, receiver) = mpsc::unbounded();
    let sender = Rc::new(sender);
    let handle = SyncHandle {
        sender: sender.clone(),
    };
    let actor = SyncActor {
        document,
        emitter,
        settings: SyncSettings { key, identity },
        transport: FetchTransport,
        servers: sync_servers
            .into_iter()
            .map(ConfiguredServer::new)
            .map(ServerState::new)
            .collect(),
        inventory,
        startup_cutoff,
        downloading: BTreeMap::new(),
        uploading: BTreeSet::new(),
        activity: Activity::Idle,
        retry_max_elapsed: Some(RETRY_MAX_ELAPSED),
        retry_max_interval: RETRY_MAX_INTERVAL,
    };
    wasm_bindgen_futures::spawn_local(async move {
        let _ = previous_stopped.await;
        actor.run(receiver).await;
    });
    handle.tick();
    handle.log_changed();

    Ok(WalletSync::Running(handle))
}

impl SyncHandle {
    fn tick(&self) {
        let _ = self.sender.unbounded_send(Message::Tick);
    }

    pub fn log_changed(&self) {
        let _ = self.sender.unbounded_send(Message::LogChanged);
    }

    pub async fn summary(&self) -> Result<SyncSummary> {
        let (reply, summary) = oneshot::channel();
        self.sender
            .unbounded_send(Message::Summary(reply))
            .map_err(|_| anyhow::anyhow!("The wallet sync actor has stopped"))?;
        summary
            .await
            .context("The wallet sync actor stopped without returning its summary")
    }

    async fn shutdown(&self) -> Result<()> {
        let (reply, stopped) = oneshot::channel();
        self.sender
            .unbounded_send(Message::Shutdown(reply))
            .map_err(|_| anyhow::anyhow!("The wallet sync actor has stopped"))?;
        stopped
            .await
            .context("The wallet sync actor stopped without confirming shutdown")
    }
}

impl<E: Emitter, T: SyncTransport> SyncActor<E, T> {
    fn begin_cycle(&mut self, now: Instant) {
        if !self.enter_cycle() {
            return;
        }
        for server in &mut self.servers {
            server.begin_cycle(now);
        }
    }

    fn enter_cycle(&mut self) -> bool {
        if let Activity::Failed(_) = self.activity {
            return false;
        }
        self.activity = Activity::Cycling;
        true
    }

    fn finish_cycle(&mut self) -> bool {
        let Activity::Cycling = self.activity else {
            return false;
        };
        self.activity = Activity::Idle;
        true
    }

    fn refresh_inventory(&mut self) -> Result<()> {
        self.inventory = inventory(&self.document.log_records()?, &self.settings.key)?;
        Ok(())
    }

    fn fill_requests(
        &mut self,
        pending: &mut FuturesUnordered<LocalBoxFuture<'static, NetworkCompletion>>,
    ) -> Result<()> {
        let mut changed = false;
        while pending.len() < MAX_CONCURRENT_REQUESTS {
            let Some(request) = self.next_request()? else {
                break;
            };
            let transport = self.transport.clone();
            let dispatched = request.clone();
            let response = transport.execute(dispatched.clone());
            let retry_max_elapsed = self.retry_max_elapsed;
            let retry_max_interval = self.retry_max_interval;
            pending.push(
                async move {
                    NetworkCompletion {
                        result: execute_with_retry(
                            transport,
                            dispatched,
                            response,
                            retry_max_elapsed,
                            retry_max_interval,
                        )
                        .await,
                        request,
                    }
                }
                .boxed_local(),
            );
            changed = true;
        }
        if changed {
            self.emit_summary();
        }
        Ok(())
    }

    fn next_request(&mut self) -> Result<Option<NetworkRequest>> {
        if let Activity::Failed(_) = self.activity {
            return Ok(None);
        }
        if let Some(request) = self.prepare_list() {
            return Ok(Some(request));
        }
        if let Some(request) = self.prepare_download()? {
            return Ok(Some(request));
        }
        self.prepare_upload()
    }

    fn prepare_list(&mut self) -> Option<NetworkRequest> {
        let peer_id = self.settings.identity.public().to_peer_id();
        for index in 0..self.servers.len() {
            let server_id = self.servers[index].configured.id;
            if !self.servers[index].list_due()
                || self.in_flight_for(server_id) >= MAX_CONCURRENT_REQUESTS_PER_SERVER
            {
                continue;
            }
            let server = &mut self.servers[index];
            server.start_list();
            return Some(NetworkRequest::List {
                server_id,
                url: format!("{}/v1/{peer_id}/list", server.configured.url),
            });
        }
        None
    }

    fn prepare_download(&mut self) -> Result<Option<NetworkRequest>> {
        for server in &self.servers {
            let server_id = server.configured.id;
            if self.in_flight_for(server_id) >= MAX_CONCURRENT_REQUESTS_PER_SERVER {
                continue;
            }
            let Some(blob_id) = server.missing_fetches.iter().copied().find(|blob_id| {
                server
                    .current_inventory()
                    .is_some_and(|inventory| inventory.contains_key(blob_id))
                    && !self.downloading.contains_key(blob_id)
            }) else {
                continue;
            };
            anyhow::ensure!(
                self.downloading.insert(blob_id, server_id).is_none(),
                "A blob download is already in flight"
            );
            return Ok(Some(NetworkRequest::Download {
                server_id,
                blob_id,
                url: format!(
                    "{}/v1/{}/blob/{}",
                    server.configured.url,
                    self.settings.identity.public().to_peer_id(),
                    format_blob_id(&blob_id)
                ),
            }));
        }

        let listed = self.current_inventories();
        for blob_id in pending_downloads(&listed, &self.inventory)? {
            if self.downloading.contains_key(&blob_id) {
                continue;
            }
            let Some(server) = self.servers.iter().find(|server| {
                server
                    .current_inventory()
                    .is_some_and(|inventory| inventory.contains_key(&blob_id))
                    && self.in_flight_for(server.configured.id) < MAX_CONCURRENT_REQUESTS_PER_SERVER
            }) else {
                continue;
            };
            let server_id = server.configured.id;
            let url = format!(
                "{}/v1/{}/blob/{}",
                server.configured.url,
                self.settings.identity.public().to_peer_id(),
                format_blob_id(&blob_id)
            );
            anyhow::ensure!(
                self.downloading.insert(blob_id, server_id).is_none(),
                "A blob download is already in flight"
            );
            return Ok(Some(NetworkRequest::Download {
                server_id,
                blob_id,
                url,
            }));
        }
        Ok(None)
    }

    fn prepare_upload(&mut self) -> Result<Option<NetworkRequest>> {
        let listed = self.current_inventories();
        for server in &self.servers {
            let server_id = server.configured.id;
            if matches!(server.uploads, UploadState::Paused { .. })
                || server.current_inventory().is_none()
                || self.in_flight_for(server_id) >= MAX_CONCURRENT_REQUESTS_PER_SERVER
            {
                continue;
            }
            let Some(blob_id) = pending_uploads(server_id, &listed, &self.inventory)?
                .into_iter()
                .find(|blob_id| !self.uploading.contains(&(server_id, *blob_id)))
            else {
                continue;
            };
            let blob = self
                .inventory
                .blobs
                .get(&blob_id)
                .context("A pending upload is absent from the local inventory")?;
            let signature = self
                .settings
                .identity
                .sign(&blob.encrypted)
                .context("Could not sign an encrypted Automerge change")?;
            let body = [signature, blob.encrypted.clone()].concat();
            anyhow::ensure!(
                self.uploading.insert((server_id, blob_id)),
                "A blob upload is already in flight"
            );
            return Ok(Some(NetworkRequest::Upload {
                server_id,
                blob_id,
                url: format!(
                    "{}/v1/{}",
                    server.configured.url,
                    self.settings.identity.public().to_peer_id()
                ),
                body,
            }));
        }
        Ok(None)
    }

    async fn handle_completion(
        &mut self,
        completion: NetworkCompletion,
        now: Instant,
    ) -> Result<()> {
        match completion.request {
            NetworkRequest::List { server_id, .. } => {
                match completion.result {
                    Ok(NetworkOutput::List(response)) => {
                        self.finish_list(server_id, &response, now)?
                    }
                    Ok(_) => bail!("A list request completed with the wrong response type"),
                    Err(error) => {
                        self.handle_transport_failure(server_id, transport_failure(error)?, now)?
                    }
                }
            }
            NetworkRequest::Upload {
                server_id, blob_id, ..
            } => {
                anyhow::ensure!(
                    self.uploading.remove(&(server_id, blob_id)),
                    "The completed blob upload was not tracked"
                );
                if matches!(
                    self.server_mut(server_id)?.health,
                    ServerHealth::Untrusted { .. }
                ) {
                    return Ok(());
                }
                match completion.result {
                    Ok(NetworkOutput::Upload) => self.finish_upload(server_id, blob_id)?,
                    Ok(_) => bail!("An upload request completed with the wrong response type"),
                    Err(error) => {
                        let failure = transport_failure(error)?;
                        if let Some(refusal) = UploadRefusal::from_failure(&failure.reason) {
                            self.server_mut(server_id)?
                                .refuse_uploads(refusal, now + SYNC_INTERVAL);
                        } else {
                            self.handle_transport_failure(server_id, failure, now)?;
                        }
                    }
                }
            }
            NetworkRequest::Download {
                server_id, blob_id, ..
            } => {
                anyhow::ensure!(
                    self.downloading.remove(&blob_id) == Some(server_id),
                    "The completed blob download was not tracked"
                );
                if matches!(
                    self.server_mut(server_id)?.health,
                    ServerHealth::Untrusted { .. }
                ) {
                    return Ok(());
                }
                match completion.result {
                    Ok(NetworkOutput::Download(encrypted)) => {
                        self.finish_download(server_id, blob_id, encrypted).await?
                    }
                    Ok(_) => bail!("A download request completed with the wrong response type"),
                    Err(error) => {
                        let failure = transport_failure(error)?;
                        if failure.reason == (SyncServerFailureReason::Http { status: 404 }) {
                            self.handle_missing_download(server_id, blob_id)?;
                        } else {
                            self.handle_transport_failure(server_id, failure, now)?;
                        }
                    }
                }
            }
        }
        self.isolate_size_disagreements()?;
        self.emit_summary();
        Ok(())
    }

    fn handle_transport_failure(
        &mut self,
        server_id: ServerId,
        failure: TransportFailure,
        now: Instant,
    ) -> Result<()> {
        if failure.is_transient() {
            return self.mark_unavailable(server_id, failure, now);
        }
        self.mark_untrusted(
            server_id,
            SyncServerFailure {
                reason: failure.reason,
                message: failure.message,
            },
        )
    }

    fn finish_list(&mut self, server_id: ServerId, response: &str, now: Instant) -> Result<()> {
        let listed = match parse_list(response) {
            Ok(listed) => listed,
            Err(error) => {
                self.mark_untrusted(
                    server_id,
                    SyncServerFailure {
                        reason: SyncServerFailureReason::InvalidInventory,
                        message: format!("Could not parse the server inventory: {error:#}"),
                    },
                )?;
                return Ok(());
            }
        };
        let fully_backed_up = self.inventory.blobs.iter().all(|(id, blob)| {
            listed
                .get(id)
                .is_some_and(|remote| remote.size_bytes == blob.encrypted.len() as u64)
        });
        let (server_index, server) = self.indexed_server_mut(server_id)?;
        if let ServerHealth::Unavailable { attempt, .. } = &server.health {
            tracing::info!(
                server_index,
                failed_attempts = *attempt,
                "Sync server recovered"
            );
        }
        if fully_backed_up {
            server.allow_uploads();
        }
        server.record_success(listed, now_millis()?, now);
        Ok(())
    }

    fn finish_upload(&mut self, server_id: ServerId, blob_id: BlobId) -> Result<()> {
        let blob = self
            .inventory
            .blobs
            .get(&blob_id)
            .context("An uploaded blob is absent from the local inventory")?;
        let created_at_ms = now_millis()?;
        let size_bytes = u64::try_from(blob.encrypted.len())
            .context("An encrypted Automerge change is too large to summarize")?;
        let local_sizes: Vec<_> = self
            .inventory
            .blobs
            .iter()
            .map(|(id, blob)| (*id, blob.encrypted.len() as u64))
            .collect();
        let server = self.server_mut(server_id)?;
        server.record_upload_accepted();
        let ServerHealth::Healthy {
            inventory,
            confirmed_at_ms,
        } = &mut server.health
        else {
            bail!("An upload completed for a sync server that is not healthy");
        };
        *confirmed_at_ms = created_at_ms;
        inventory.insert(
            blob_id,
            ListedBlob {
                blob_id,
                created_at_ms,
                size_bytes,
            },
        );
        let fully_backed_up = local_sizes.iter().all(|(id, size)| {
            inventory
                .get(id)
                .is_some_and(|remote| remote.size_bytes == *size)
        });
        if fully_backed_up {
            server.allow_uploads();
        }
        Ok(())
    }

    async fn finish_download(
        &mut self,
        server_id: ServerId,
        blob_id: BlobId,
        encrypted: Vec<u8>,
    ) -> Result<()> {
        if crypto::blob_id(&encrypted) != blob_id {
            self.mark_untrusted(
                server_id,
                SyncServerFailure {
                    reason: SyncServerFailureReason::Integrity,
                    message: format!(
                        "The server returned bytes that do not match blob {}",
                        format_blob_id(&blob_id)
                    ),
                },
            )?;
            return Ok(());
        }
        self.server_mut(server_id)?.missing_fetches.remove(&blob_id);
        if self.inventory.blobs.contains_key(&blob_id) {
            return Ok(());
        }
        let change = match decode_download(&self.settings.key, blob_id, &encrypted)? {
            DownloadedBlob::Change(change) => change,
            DownloadedBlob::AddressedElsewhere => {
                self.document.skip(blob_id).await?;
                self.refresh_inventory()?;
                tracing::warn!("Skipped a synchronized blob addressed to another document");
                return Ok(());
            }
        };
        let created_at_ms = remote_blobs(&self.current_inventories())?
            .get(&blob_id)
            .and_then(|remote| {
                remote
                    .sources
                    .values()
                    .map(|listed| listed.created_at_ms)
                    .min()
            })
            .context("A downloaded blob is absent from the server inventories")?;
        self.document
            .receive_created_at(change, created_at_ms)
            .await
            .context("Could not apply a downloaded Automerge change")?;
        self.refresh_inventory()
    }

    fn handle_missing_download(&mut self, server_id: ServerId, blob_id: BlobId) -> Result<()> {
        let server = self.server_mut(server_id)?;
        if !server.missing_fetches.insert(blob_id) {
            self.mark_untrusted(
                server_id,
                SyncServerFailure {
                    reason: SyncServerFailureReason::ListedBlobMissing,
                    message: format!(
                        "The server repeatedly listed blob {} but returned HTTP 404",
                        format_blob_id(&blob_id)
                    ),
                },
            )?;
            return Ok(());
        }
        server.recheck_inventory()
    }

    fn mark_unavailable(
        &mut self,
        server_id: ServerId,
        failure: TransportFailure,
        now: Instant,
    ) -> Result<()> {
        let (server_index, server) = self.indexed_server_mut(server_id)?;
        server.record_unavailable(
            SyncServerFailure {
                reason: failure.reason,
                message: failure.message,
            },
            now,
            RETRY_RECHECK_INTERVAL,
        )?;
        if let ServerHealth::Unavailable {
            attempt, failure, ..
        } = &server.health
        {
            if attempt.is_power_of_two() {
                tracing::warn!(
                    server_index,
                    attempt = *attempt,
                    reason = ?failure.reason,
                    "Sync server unavailable, retrying"
                );
            }
        }
        Ok(())
    }

    fn mark_untrusted(&mut self, server_id: ServerId, failure: SyncServerFailure) -> Result<()> {
        let (server_index, server) = self.indexed_server_mut(server_id)?;
        tracing::error!(
            server_index,
            reason = ?failure.reason,
            "Stopped using a sync server that violated the content-addressed protocol"
        );
        server.record_untrusted(failure);
        Ok(())
    }

    fn isolate_size_disagreements(&mut self) -> Result<()> {
        loop {
            let listed = self.current_inventories();
            let mut claimants = BTreeMap::<BlobId, Vec<(ServerId, u64)>>::new();
            for (server_id, inventory) in &listed {
                for (blob_id, blob) in inventory {
                    claimants
                        .entry(*blob_id)
                        .or_default()
                        .push((*server_id, blob.size_bytes));
                }
            }
            let mut invalid = BTreeSet::new();
            for (blob_id, claims) in claimants {
                if let Some(local) = self.inventory.blobs.get(&blob_id) {
                    let expected = u64::try_from(local.encrypted.len())
                        .context("An encrypted Automerge change is too large to validate")?;
                    invalid.extend(
                        claims.into_iter().filter_map(|(server_id, size)| {
                            (size != expected).then_some(server_id)
                        }),
                    );
                    continue;
                }
                let sizes = claims
                    .iter()
                    .map(|(_, size)| *size)
                    .collect::<BTreeSet<_>>();
                if sizes.len() > 1 {
                    invalid.extend(claims.into_iter().map(|(server_id, _)| server_id));
                }
            }
            if invalid.is_empty() {
                return Ok(());
            }
            for server_id in invalid {
                self.mark_untrusted(
                    server_id,
                    SyncServerFailure {
                        reason: SyncServerFailureReason::InconsistentSize,
                        message: "The server disagreed on an encrypted blob size".to_owned(),
                    },
                )?;
            }
        }
    }

    fn configured_summary(&self) -> Result<ConfiguredSyncSummary> {
        configured_summary(
            &self.inventory,
            &self.servers,
            &self.startup_cutoff,
            &self.downloading,
            &self.uploading,
            Instant::now(),
        )
    }

    fn current_summary(&self) -> SyncSummary {
        if let Activity::Failed(error) = &self.activity {
            return SyncSummary::Failed {
                error: error.clone(),
            };
        }
        if !self.servers.iter().any(|server| server.has_answered()) {
            return SyncSummary::Checking;
        }
        match self.configured_summary() {
            Ok(summary) => SyncSummary::Configured(summary),
            Err(error) => SyncSummary::Failed {
                error: format!("Could not read the wallet synchronization summary: {error:#}"),
            },
        }
    }

    fn emit_summary(&self) {
        self.emitter
            .emit(EngineEvent::SyncSummary(self.current_summary()));
    }

    fn fail_local(&mut self, message: &str, error: anyhow::Error) {
        let error = format!("{message}: {error:#}");
        tracing::error!(step = message, "Wallet sync stopped");
        self.activity = Activity::Failed(error);
        self.emit_summary();
    }

    fn current_inventories(&self) -> RemoteInventories {
        self.servers
            .iter()
            .filter_map(|server| {
                server
                    .current_inventory()
                    .map(|inventory| (server.configured.id, inventory.clone()))
            })
            .collect()
    }

    fn in_flight_for(&self, server_id: ServerId) -> usize {
        usize::from(
            self.servers
                .iter()
                .any(|server| server.configured.id == server_id && server.list_in_flight()),
        ) + self
            .downloading
            .values()
            .filter(|downloading| **downloading == server_id)
            .count()
            + self
                .uploading
                .iter()
                .filter(|(uploading, _)| *uploading == server_id)
                .count()
    }

    fn server_mut(&mut self, server_id: ServerId) -> Result<&mut ServerState> {
        let (_, server) = self.indexed_server_mut(server_id)?;
        Ok(server)
    }

    fn indexed_server_mut(&mut self, server_id: ServerId) -> Result<(usize, &mut ServerState)> {
        self.servers
            .iter_mut()
            .enumerate()
            .find(|(_, server)| server.configured.id == server_id)
            .context("A network request named an unknown sync server")
    }

    #[cfg(test)]
    async fn drive_cycle(&mut self) -> Result<()> {
        self.begin_cycle(Instant::now());
        let mut pending = FuturesUnordered::new();
        loop {
            self.fill_requests(&mut pending)?;
            let Some(completion) = pending.next().await else {
                break;
            };
            self.handle_completion(completion, Instant::now()).await?;
        }
        self.finish_cycle();
        Ok(())
    }
}

async fn execute_with_retry<T: SyncTransport>(
    transport: T,
    request: NetworkRequest,
    first_response: LocalBoxFuture<'static, std::result::Result<NetworkOutput, TransportFailure>>,
    max_elapsed_time: Option<Duration>,
    max_interval: Duration,
) -> Result<NetworkOutput> {
    let description = request.description();
    let mut first_response = Some(first_response);
    swap_bob::retry::retry(
        description,
        || {
            let response = if let Some(response) = first_response.take() {
                response
            } else {
                transport.execute(request.clone())
            };
            async move {
                response.await.map_err(|failure| {
                    let transient = failure.is_transient();
                    let error = anyhow::Error::new(failure);
                    if transient {
                        return backoff::Error::transient(error);
                    }
                    backoff::Error::permanent(error)
                })
            }
        },
        max_elapsed_time,
        max_interval,
    )
    .await
}

fn transport_failure(error: anyhow::Error) -> Result<TransportFailure> {
    error
        .downcast::<TransportFailure>()
        .context("The synchronization retry returned an unexpected error")
}

impl<E: Emitter, T: SyncTransport> SyncActor<E, T> {
    async fn run(mut self, mut receiver: mpsc::UnboundedReceiver<Message>) {
        self.emit_summary();
        let mut pending = FuturesUnordered::new();
        let mut timer = Fuse::<futures_timer::Delay>::terminated();
        loop {
            let event = if pending.is_empty() {
                futures::select_biased! {
                    message = receiver.next().fuse() => ActorEvent::Message(message),
                    () = timer => ActorEvent::Timer,
                }
            } else {
                futures::select_biased! {
                    message = receiver.next().fuse() => ActorEvent::Message(message),
                    completion = pending.next().fuse() => ActorEvent::Network(completion),
                    () = timer => ActorEvent::Timer,
                }
            };
            match event {
                ActorEvent::Message(Some(Message::Tick)) | ActorEvent::Timer => {
                    self.begin_cycle(Instant::now());
                }
                ActorEvent::Message(Some(Message::LogChanged)) => {
                    self.enter_cycle();
                    if let Err(error) = self.refresh_inventory() {
                        self.fail_local("Could not refresh the local wallet inventory", error);
                        pending.clear();
                    }
                }
                ActorEvent::Message(Some(Message::Summary(reply))) => {
                    let _ = reply.send(self.current_summary());
                }
                ActorEvent::Message(Some(Message::Shutdown(reply))) => {
                    pending.clear();
                    let _ = reply.send(());
                    return;
                }
                ActorEvent::Message(None) => return,
                ActorEvent::Network(Some(completion)) => {
                    if let Err(error) = self.handle_completion(completion, Instant::now()).await {
                        self.fail_local("Could not reconcile synchronized wallet changes", error);
                        pending.clear();
                    }
                }
                ActorEvent::Network(None) => {
                    self.fail_local(
                        "Could not reconcile synchronized wallet changes",
                        anyhow::anyhow!("The network request set ended without a completion"),
                    );
                }
            }
            if !matches!(self.activity, Activity::Failed(_)) {
                if let Err(error) = self.fill_requests(&mut pending) {
                    self.fail_local("Could not prepare wallet synchronization", error);
                    pending.clear();
                }
            }
            if pending.is_empty() && self.finish_cycle() {
                self.emit_summary();
                timer = futures_timer::Delay::new(self.next_tick_delay(Instant::now())).fuse();
            }
        }
    }

    fn next_tick_delay(&self, now: Instant) -> Duration {
        self.servers
            .iter()
            .flat_map(|server| server.deadlines().into_iter().flatten())
            .map(|deadline| deadline.saturating_duration_since(now))
            .min()
            .unwrap_or(SYNC_INTERVAL)
            .min(SYNC_INTERVAL)
    }
}

enum ActorEvent {
    Message(Option<Message>),
    Network(Option<NetworkCompletion>),
    Timer,
}

fn format_server_id(server_id: ServerId) -> String {
    format_blob_id(&server_id.0)
}

#[cfg(test)]
mod tests;
