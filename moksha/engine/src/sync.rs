use crate::{
    channel::{
        ConfiguredSyncSummary, Emitter, EngineEvent, SyncChangeset, SyncLastConfirmation,
        SyncLocalState, SyncReplicaCoverage, SyncReplicaState, SyncReplicaTarget,
        SyncServerFailure, SyncServerFailureReason, SyncServerHealth, SyncServerSummary,
        SyncServerUrls, SyncStartupCoverage, SyncStartupTargetState, SyncSummary,
    },
    document::Document,
    log::{Record, StoredRecord},
};
use anyhow::{bail, Context, Result};
use bdk_wallet::bitcoin::Network;
use chacha20poly1305::{
    aead::{Aead, KeyInit},
    ChaCha20Poly1305, Nonce,
};
use futures::channel::{mpsc, oneshot};
use futures::{future::LocalBoxFuture, stream::FuturesUnordered, FutureExt, StreamExt};
use hmac::{Hmac, Mac};
use libp2p::identity;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    time::Duration,
};
use web_time::Instant;

use {
    std::{
        cell::RefCell,
        rc::{Rc, Weak},
    },
    wasm_bindgen::{JsCast, JsValue},
    wasm_bindgen_futures::JsFuture,
};

const SYNC_KEY_DOMAIN: &[u8] = b"eigenwallet/moksha-engine/content-addressed-sync-encryption";
const NONCE_LEN: usize = 12;
const MAX_CONCURRENT_REQUESTS: usize = 4;
const MAX_CONCURRENT_REQUESTS_PER_SERVER: usize = 1;
const REQUEST_DEADLINE: Duration = Duration::from_secs(15);
const RETRY_MAX_ELAPSED: Duration = Duration::from_secs(30);
const RETRY_MAX_INTERVAL: Duration = Duration::from_secs(30);
const RETRY_RECHECK_INTERVAL: Duration = Duration::from_secs(1);
const SYNC_INTERVAL: Duration = Duration::from_secs(30);

type HmacSha256 = Hmac<Sha256>;

thread_local! {
    static ACTIVE_SYNC: RefCell<Option<WalletSync>> = const { RefCell::new(None) };
}

#[derive(Default)]
struct LogState {
    skipped: BTreeSet<BlobId>,
    changes: Vec<LoggedChange>,
}

#[derive(Clone)]
struct LoggedChange {
    created_at_ms: i64,
    ours: bool,
    bytes: Vec<u8>,
}

type BlobId = [u8; 32];

#[derive(Clone, Copy, Debug, Ord, PartialOrd, Eq, PartialEq)]
struct ServerId([u8; 32]);

type RemoteInventory = BTreeMap<BlobId, ListedBlob>;
type RemoteInventories = BTreeMap<ServerId, RemoteInventory>;

struct Inventory {
    skipped: BTreeSet<BlobId>,
    blobs: BTreeMap<BlobId, HaveBlob>,
}

#[derive(Clone)]
struct HaveBlob {
    created_at_ms: i64,
    authored_here: bool,
    received_remotely: bool,
    bytes: Vec<u8>,
    encrypted: Vec<u8>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct ListedBlob {
    blob_id: BlobId,
    created_at_ms: i64,
    size_bytes: u64,
}

#[derive(Debug, Eq, PartialEq)]
struct RemoteBlob<'a> {
    size_bytes: u64,
    sources: BTreeMap<ServerId, &'a ListedBlob>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct ReplicaCoverage {
    confirmed: usize,
    configured: usize,
}

#[derive(Deserialize)]
struct ListedBlobWire {
    blob_id: String,
    created_at_ms: i64,
    size: u64,
}

pub(crate) async fn summary() -> Result<SyncSummary> {
    let active = ACTIVE_SYNC
        .with(|slot| slot.borrow().clone())
        .context("No wallet synchronization state is active")?;
    match active {
        WalletSync::NotConfigured => Ok(SyncSummary::NotConfigured),
        WalletSync::Running(active) => active.summary().await,
    }
}

fn configured_summary(
    inventory: &Inventory,
    servers: &[ServerState],
    startup_cutoff: &BTreeSet<BlobId>,
    downloading: &BTreeMap<BlobId, ServerId>,
    uploading: &BTreeSet<(ServerId, BlobId)>,
    now: Instant,
) -> Result<ConfiguredSyncSummary> {
    let listed = servers
        .iter()
        .filter_map(|server| {
            server
                .current_inventory()
                .map(|inventory| (server.configured.id, inventory.clone()))
        })
        .collect::<RemoteInventories>();
    let remote = remote_blobs(&listed)?;
    let blob_ids = remote
        .keys()
        .chain(inventory.blobs.keys())
        .copied()
        .collect::<BTreeSet<_>>();
    let mut rows = Vec::with_capacity(blob_ids.len());
    for blob_id in blob_ids {
        let have = inventory.blobs.get(&blob_id);
        let remote = remote.get(&blob_id);
        let (created_at_ms, size_bytes) = if let Some(have) = have {
            (
                have.created_at_ms,
                u64::try_from(have.encrypted.len())
                    .context("An encrypted Automerge change is too large to summarize")?,
            )
        } else {
            let remote = remote.context("A listed blob is absent from the remote inventory")?;
            let created_at_ms = remote
                .sources
                .values()
                .map(|listed| listed.created_at_ms)
                .min()
                .context("A remote blob has no source server")?;
            (created_at_ms, remote.size_bytes)
        };
        let source_count = u32::try_from(remote.map_or(0, |blob| blob.sources.len()))
            .context("Too many sync servers advertise one blob")?;
        let local = if let Some(server_id) = downloading.get(&blob_id) {
            SyncLocalState::Downloading {
                from_server_id: format_server_id(*server_id),
                source_count,
            }
        } else if let Some(have) = have {
            SyncLocalState::Applied {
                authored_here: have.authored_here,
                received_remotely: have.received_remotely,
            }
        } else if inventory.skipped.contains(&blob_id) {
            SyncLocalState::Skipped
        } else {
            SyncLocalState::Missing { source_count }
        };
        let targets = servers
            .iter()
            .map(|server| {
                let state = match &server.health {
                    ServerHealth::Healthy => {
                        let confirmed_at_ms = server
                            .last_confirmed_at_ms
                            .context("A healthy sync server has no confirmation timestamp")?;
                        if let Some(listed) = server
                            .current_inventory()
                            .and_then(|inventory| inventory.get(&blob_id))
                        {
                            SyncReplicaState::Present {
                                server_created_at_ms: listed.created_at_ms,
                                confirmed_at_ms,
                            }
                        } else if uploading.contains(&(server.configured.id, blob_id)) {
                            SyncReplicaState::Uploading
                        } else {
                            SyncReplicaState::Missing
                        }
                    }
                    ServerHealth::Checking => SyncReplicaState::Unknown,
                    ServerHealth::Unavailable(_) => SyncReplicaState::Unavailable,
                    ServerHealth::Untrusted(_) => SyncReplicaState::Untrusted,
                };
                Ok(SyncReplicaTarget {
                    server_id: format_server_id(server.configured.id),
                    state,
                })
            })
            .collect::<Result<Vec<_>>>()?;
        let replicas = SyncReplicaCoverage {
            confirmed_targets: count_targets(&targets, |state| {
                matches!(state, SyncReplicaState::Present { .. })
            })?,
            configured_targets: u32::try_from(targets.len())
                .context("Too many configured synchronization targets")?,
            missing_targets: count_targets(&targets, |state| {
                matches!(state, SyncReplicaState::Missing)
            })?,
            uploading_targets: count_targets(&targets, |state| {
                matches!(state, SyncReplicaState::Uploading)
            })?,
            unconfirmed_targets: count_targets(&targets, |state| {
                matches!(
                    state,
                    SyncReplicaState::Unknown
                        | SyncReplicaState::Unavailable
                        | SyncReplicaState::Untrusted
                )
            })?,
        };
        rows.push(SyncChangeset {
            blob_id: format_blob_id(&blob_id),
            created_at_ms,
            encrypted_size_bytes: size_bytes,
            local,
            replicas,
            servers: targets,
        });
    }
    rows.sort_by(|left, right| {
        right
            .created_at_ms
            .cmp(&left.created_at_ms)
            .then_with(|| left.blob_id.cmp(&right.blob_id))
    });

    let server_summaries = servers
        .iter()
        .map(|server| server_summary(server, startup_cutoff, now))
        .collect::<Result<Vec<_>>>()?;
    let startup = SyncStartupCoverage {
        confirmed_targets: count_startup_targets(&server_summaries, |state| {
            matches!(state, SyncStartupTargetState::Confirmed)
        })?,
        configured_targets: u32::try_from(server_summaries.len())
            .context("Too many configured synchronization targets")?,
        missing_targets: count_startup_targets(&server_summaries, |state| {
            matches!(state, SyncStartupTargetState::Missing)
        })?,
        unconfirmed_targets: count_startup_targets(&server_summaries, |state| {
            matches!(state, SyncStartupTargetState::Unconfirmed)
        })?,
    };

    Ok(ConfiguredSyncSummary {
        servers: server_summaries,
        startup,
        rows,
    })
}

fn count_targets(
    targets: &[SyncReplicaTarget],
    predicate: impl Fn(&SyncReplicaState) -> bool,
) -> Result<u32> {
    u32::try_from(
        targets
            .iter()
            .filter(|target| predicate(&target.state))
            .count(),
    )
    .context("Too many synchronization targets to summarize")
}

fn count_startup_targets(
    servers: &[SyncServerSummary],
    predicate: impl Fn(SyncStartupTargetState) -> bool,
) -> Result<u32> {
    u32::try_from(
        servers
            .iter()
            .filter(|server| predicate(server.startup))
            .count(),
    )
    .context("Too many startup synchronization targets to summarize")
}

fn server_summary(
    server: &ServerState,
    startup_cutoff: &BTreeSet<BlobId>,
    now: Instant,
) -> Result<SyncServerSummary> {
    let startup = if let Some(inventory) = server.current_inventory() {
        if startup_cutoff
            .iter()
            .all(|blob_id| inventory.contains_key(blob_id))
        {
            SyncStartupTargetState::Confirmed
        } else {
            SyncStartupTargetState::Missing
        }
    } else {
        SyncStartupTargetState::Unconfirmed
    };
    let health = match &server.health {
        ServerHealth::Checking => SyncServerHealth::Checking {
            last_confirmation: last_confirmation(server.last_confirmed_at_ms),
        },
        ServerHealth::Healthy => SyncServerHealth::Healthy {
            confirmed_at_ms: server
                .last_confirmed_at_ms
                .context("A healthy sync server has no confirmation timestamp")?,
        },
        ServerHealth::Unavailable(failure) => {
            let retry_at = server
                .retry_at
                .context("An unavailable sync server has no retry deadline")?;
            let retry_in_ms = u64::try_from(retry_at.saturating_duration_since(now).as_millis())
                .context("The sync retry delay is too large to summarize")?;
            SyncServerHealth::Unavailable {
                failure: failure.clone(),
                retry_attempt: server.retry_attempt,
                retry_in_ms,
                last_confirmation: last_confirmation(server.last_confirmed_at_ms),
            }
        }
        ServerHealth::Untrusted(failure) => SyncServerHealth::Untrusted {
            failure: failure.clone(),
            last_confirmation: last_confirmation(server.last_confirmed_at_ms),
        },
    };
    Ok(SyncServerSummary {
        server_id: format_server_id(server.configured.id),
        url: server.configured.url.clone(),
        whitelist_pending: server.whitelist_pending,
        quota_exceeded: server.quota_exceeded,
        health,
        startup,
    })
}

fn last_confirmation(confirmed_at_ms: Option<i64>) -> SyncLastConfirmation {
    match confirmed_at_ms {
        Some(confirmed_at_ms) => SyncLastConfirmation::At { confirmed_at_ms },
        None => SyncLastConfirmation::Never,
    }
}

fn fold(records: &[StoredRecord]) -> Result<LogState> {
    let mut state = LogState::default();
    for stored in records {
        match &stored.record {
            Record::Change(change) => {
                let _ = u64::try_from(change.bytes.len())
                    .context("An Automerge change is too large to summarize")?;
                state.changes.push(LoggedChange {
                    created_at_ms: change.created_at_ms,
                    ours: change.ours,
                    bytes: change.bytes.clone(),
                });
            }
            Record::Baseline => {}
            Record::SkippedBlob { blob_id } => {
                state.skipped.insert(*blob_id);
            }
        }
    }
    Ok(state)
}

fn inventory(records: &[StoredRecord], key: &[u8; 32]) -> Result<Inventory> {
    let state = fold(records)?;
    let mut blobs: BTreeMap<BlobId, HaveBlob> = BTreeMap::new();
    for change in state.changes {
        let encrypted = encrypt(key, &change.bytes)?;
        let blob_id = blob_id(&encrypted);
        if let Some(existing) = blobs.get_mut(&blob_id) {
            anyhow::ensure!(
                existing.bytes == change.bytes,
                "Two Automerge changes produced one encrypted blob id"
            );
            existing.authored_here |= change.ours;
            existing.received_remotely |= !change.ours;
            continue;
        }
        blobs.insert(
            blob_id,
            HaveBlob {
                created_at_ms: change.created_at_ms,
                authored_here: change.ours,
                received_remotely: !change.ours,
                bytes: change.bytes,
                encrypted,
            },
        );
    }
    Ok(Inventory {
        skipped: state.skipped,
        blobs,
    })
}

fn remote_blobs(listed: &RemoteInventories) -> Result<BTreeMap<BlobId, RemoteBlob<'_>>> {
    let mut remote = BTreeMap::<BlobId, RemoteBlob<'_>>::new();
    for (server_id, inventory) in listed {
        for (blob_id, listed_blob) in inventory {
            let entry = remote.entry(*blob_id).or_insert_with(|| RemoteBlob {
                size_bytes: listed_blob.size_bytes,
                sources: BTreeMap::new(),
            });
            anyhow::ensure!(
                entry.size_bytes == listed_blob.size_bytes,
                "Sync servers disagree on the encrypted size of blob {}",
                format_blob_id(blob_id)
            );
            entry.sources.insert(*server_id, listed_blob);
        }
    }
    Ok(remote)
}

fn pending_downloads(listed: &RemoteInventories, inventory: &Inventory) -> Result<Vec<BlobId>> {
    Ok(remote_blobs(listed)?
        .keys()
        .filter(|blob_id| {
            !inventory.blobs.contains_key(*blob_id) && !inventory.skipped.contains(*blob_id)
        })
        .copied()
        .collect())
}

fn pending_uploads(
    server_id: ServerId,
    listed: &RemoteInventories,
    inventory: &Inventory,
) -> Result<Vec<BlobId>> {
    let server = listed
        .get(&server_id)
        .context("A configured sync server has no remote inventory")?;
    Ok(inventory
        .blobs
        .keys()
        .filter(|blob_id| !server.contains_key(*blob_id))
        .copied()
        .collect())
}

fn download_sources(blob_id: BlobId, listed: &RemoteInventories) -> Vec<ServerId> {
    listed
        .iter()
        .filter_map(|(server_id, inventory)| inventory.contains_key(&blob_id).then_some(*server_id))
        .collect()
}

fn replica_coverage(blob_id: BlobId, listed: &RemoteInventories) -> ReplicaCoverage {
    ReplicaCoverage {
        confirmed: listed
            .values()
            .filter(|inventory| inventory.contains_key(&blob_id))
            .count(),
        configured: listed.len(),
    }
}

fn parse_list(response: &str) -> Result<BTreeMap<BlobId, ListedBlob>> {
    let wire: Vec<ListedBlobWire> =
        serde_json::from_str(response).context("The sync server returned an invalid blob list")?;
    let mut listed = BTreeMap::new();
    for blob in wire {
        anyhow::ensure!(
            blob.created_at_ms >= 0,
            "A listed blob has a negative creation time"
        );
        let blob_id = parse_blob_id(&blob.blob_id)?;
        anyhow::ensure!(
            listed
                .insert(
                    blob_id,
                    ListedBlob {
                        blob_id,
                        created_at_ms: blob.created_at_ms,
                        size_bytes: blob.size,
                    },
                )
                .is_none(),
            "The sync server listed blob {} twice",
            format_blob_id(&blob_id)
        );
    }
    Ok(listed)
}

fn parse_blob_id(encoded: &str) -> Result<BlobId> {
    anyhow::ensure!(
        encoded.len() == 64
            && encoded
                .as_bytes()
                .iter()
                .all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f')),
        "The sync server returned an invalid blob id"
    );
    let mut blob_id = [0_u8; 32];
    for (index, byte) in blob_id.iter_mut().enumerate() {
        let start = index * 2;
        *byte = u8::from_str_radix(&encoded[start..start + 2], 16)
            .context("The sync server returned an invalid blob id")?;
    }
    Ok(blob_id)
}

fn format_blob_id(blob_id: &BlobId) -> String {
    blob_id.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn server_id(url: &str) -> ServerId {
    ServerId(Sha256::digest(url.as_bytes()).into())
}

fn now_millis() -> Result<i64> {
    Ok(crate::wallet::now_micros() / 1_000)
}

fn derive_key(seed: &[u8; 64], network: Network) -> [u8; 32] {
    let mut digest = Sha256::new();
    digest.update(SYNC_KEY_DOMAIN);
    digest.update([0]);
    digest.update(network.to_string().as_bytes());
    digest.update([0]);
    digest.update(seed);
    digest.finalize().into()
}

fn encrypt(key: &[u8; 32], plaintext: &[u8]) -> Result<Vec<u8>> {
    let change = automerge::Change::from_bytes(plaintext.to_vec())
        .context("Could not derive the Automerge change hash")?;
    let mut hmac =
        <HmacSha256 as Mac>::new_from_slice(key).expect("HMAC-SHA256 accepts a 32-byte key");
    hmac.update(change.hash().as_ref());
    let digest = hmac.finalize().into_bytes();
    let mut nonce = [0_u8; NONCE_LEN];
    nonce.copy_from_slice(&digest[..NONCE_LEN]);
    let ciphertext = ChaCha20Poly1305::new(key.into())
        .encrypt(Nonce::from_slice(&nonce), plaintext)
        .map_err(|_| anyhow::anyhow!("Could not encrypt the Automerge change"))?;
    Ok([nonce.to_vec(), ciphertext].concat())
}

fn blob_id(encrypted: &[u8]) -> [u8; 32] {
    Sha256::digest(encrypted).into()
}

fn decrypt(key: &[u8; 32], encrypted: &[u8]) -> Result<Vec<u8>> {
    let Some((nonce, ciphertext)) = encrypted.split_at_checked(NONCE_LEN) else {
        bail!("The encrypted Automerge change has no nonce");
    };
    ChaCha20Poly1305::new(key.into())
        .decrypt(Nonce::from_slice(nonce), ciphertext)
        .map_err(|_| anyhow::anyhow!("Could not decrypt the Automerge change"))
}

enum DownloadedBlob {
    Change(Vec<u8>),
    AddressedElsewhere,
}

fn decode_download(key: &[u8; 32], expected: BlobId, encrypted: &[u8]) -> Result<DownloadedBlob> {
    anyhow::ensure!(
        blob_id(encrypted) == expected,
        "The sync server returned a blob under the wrong id"
    );
    Ok(match decrypt(key, encrypted) {
        Ok(change) => DownloadedBlob::Change(change),
        Err(_) => DownloadedBlob::AddressedElsewhere,
    })
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct ConfiguredServer {
    id: ServerId,
    url: String,
}

impl ConfiguredServer {
    fn new(url: String) -> Self {
        Self {
            id: server_id(&url),
            url,
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
enum ServerHealth {
    Checking,
    Healthy,
    Unavailable(SyncServerFailure),
    Untrusted(SyncServerFailure),
}

struct ServerState {
    configured: ConfiguredServer,
    inventory: Option<RemoteInventory>,
    health: ServerHealth,
    whitelist_pending: bool,
    quota_exceeded: bool,
    upload_retry_at: Option<Instant>,
    checked: bool,
    needs_list: bool,
    listing: bool,
    retry_attempt: u32,
    retry_at: Option<Instant>,
    next_list_at: Option<Instant>,
    last_confirmed_at_ms: Option<i64>,
    missing_fetches: BTreeSet<BlobId>,
}

impl ServerState {
    fn new(configured: ConfiguredServer) -> Self {
        Self {
            configured,
            inventory: None,
            health: ServerHealth::Checking,
            whitelist_pending: false,
            quota_exceeded: false,
            upload_retry_at: None,
            checked: false,
            needs_list: false,
            listing: false,
            retry_attempt: 0,
            retry_at: None,
            next_list_at: None,
            last_confirmed_at_ms: None,
            missing_fetches: BTreeSet::new(),
        }
    }

    fn current_inventory(&self) -> Option<&RemoteInventory> {
        matches!(self.health, ServerHealth::Healthy)
            .then_some(self.inventory.as_ref())
            .flatten()
    }

    fn record_success(&mut self, inventory: RemoteInventory, confirmed_at_ms: i64, now: Instant) {
        self.inventory = Some(inventory);
        self.health = ServerHealth::Healthy;
        self.last_confirmed_at_ms = Some(confirmed_at_ms);
        self.checked = true;
        self.needs_list = false;
        self.listing = false;
        self.retry_attempt = 0;
        self.retry_at = None;
        self.next_list_at = Some(now + SYNC_INTERVAL);
        self.missing_fetches.retain(|blob_id| {
            self.inventory
                .as_ref()
                .is_some_and(|listed| listed.contains_key(blob_id))
        });
    }

    fn record_unavailable(
        &mut self,
        failure: SyncServerFailure,
        now: Instant,
        delay: Duration,
    ) -> Result<()> {
        self.retry_attempt = self
            .retry_attempt
            .checked_add(1)
            .context("The sync retry counter overflowed")?;
        let retry_at = now + delay;
        self.retry_at = Some(retry_at);
        self.next_list_at = Some(retry_at);
        self.health = ServerHealth::Unavailable(failure);
        self.checked = true;
        self.needs_list = false;
        self.listing = false;
        Ok(())
    }

    fn record_untrusted(&mut self, failure: SyncServerFailure) {
        self.whitelist_pending = false;
        self.quota_exceeded = false;
        self.upload_retry_at = None;
        self.health = ServerHealth::Untrusted(failure);
        self.checked = true;
        self.needs_list = false;
        self.listing = false;
        self.retry_at = None;
        self.next_list_at = None;
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
enum NetworkRequest {
    List {
        server_id: ServerId,
        url: String,
    },
    Upload {
        server_id: ServerId,
        blob_id: BlobId,
        url: String,
        body: Vec<u8>,
    },
    Download {
        server_id: ServerId,
        blob_id: BlobId,
        url: String,
    },
}

impl NetworkRequest {
    #[cfg(test)]
    fn server_id(&self) -> ServerId {
        match self {
            Self::List { server_id, .. }
            | Self::Upload { server_id, .. }
            | Self::Download { server_id, .. } => *server_id,
        }
    }

    fn description(&self) -> &'static str {
        match self {
            Self::List { .. } => "list synchronized wallet changes",
            Self::Upload { .. } => "upload a synchronized wallet change",
            Self::Download { .. } => "download a synchronized wallet change",
        }
    }
}

enum NetworkOutput {
    List(String),
    Upload,
    Download(Vec<u8>),
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct TransportFailure {
    reason: SyncServerFailureReason,
    message: String,
}

impl TransportFailure {
    fn new(reason: SyncServerFailureReason, message: impl Into<String>) -> Self {
        Self {
            reason,
            message: message.into(),
        }
    }

    fn is_transient(&self) -> bool {
        match &self.reason {
            SyncServerFailureReason::Timeout | SyncServerFailureReason::Network => true,
            SyncServerFailureReason::Http { status } => {
                *status == 408 || *status == 429 || (500..=599).contains(status)
            }
            SyncServerFailureReason::InvalidResponse
            | SyncServerFailureReason::InvalidInventory
            | SyncServerFailureReason::Integrity
            | SyncServerFailureReason::InconsistentSize
            | SyncServerFailureReason::ListedBlobMissing => false,
        }
    }
}

impl std::fmt::Display for TransportFailure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for TransportFailure {}

struct NetworkCompletion {
    request: NetworkRequest,
    result: Result<NetworkOutput>,
}

trait SyncTransport: Clone + 'static {
    fn execute(
        &self,
        request: NetworkRequest,
    ) -> LocalBoxFuture<'static, std::result::Result<NetworkOutput, TransportFailure>>;
}

#[derive(Clone, Copy)]
struct FetchTransport;

impl SyncTransport for FetchTransport {
    fn execute(
        &self,
        request: NetworkRequest,
    ) -> LocalBoxFuture<'static, std::result::Result<NetworkOutput, TransportFailure>> {
        async move {
            match request {
                NetworkRequest::List { url, .. } => get_text(&url).await.map(NetworkOutput::List),
                NetworkRequest::Upload { url, body, .. } => post_bytes(&url, &body)
                    .await
                    .map(|()| NetworkOutput::Upload),
                NetworkRequest::Download { url, .. } => {
                    get_bytes(&url).await.map(NetworkOutput::Download)
                }
            }
        }
        .boxed_local()
    }
}

struct SyncSettings {
    key: [u8; 32],
    identity: identity::Keypair,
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
    fatal_error: Option<String>,
    cycle_active: bool,
    retry_max_elapsed: Option<Duration>,
    retry_max_interval: Duration,
    sender: Weak<mpsc::UnboundedSender<Message>>,
    timer_generation: u64,
}

#[derive(Clone)]
struct SyncHandle {
    sender: Rc<mpsc::UnboundedSender<Message>>,
}

#[derive(Clone)]
enum WalletSync {
    NotConfigured,
    Running(SyncHandle),
}

enum Message {
    Tick { generation: Option<u64> },
    LogChanged,
    Summary(oneshot::Sender<SyncSummary>),
    Shutdown(oneshot::Sender<()>),
}

pub(crate) async fn start_wallet<E: Emitter + 'static>(
    seed: &[u8; 64],
    identity: identity::Keypair,
    sync_servers: SyncServerUrls,
    network: Network,
    document: Document,
    emitter: E,
) -> Result<()> {
    anyhow::ensure!(
        ACTIVE_SYNC.with(|slot| slot.borrow().is_none()),
        "A wallet sync actor is already active"
    );
    let sync_servers = sync_servers.into_urls();
    if sync_servers.is_empty() {
        ACTIVE_SYNC.with(|slot| slot.borrow_mut().replace(WalletSync::NotConfigured));
        return Ok(());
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
        fatal_error: None,
        cycle_active: false,
        retry_max_elapsed: Some(RETRY_MAX_ELAPSED),
        retry_max_interval: RETRY_MAX_INTERVAL,
        sender: Rc::downgrade(&sender),
        timer_generation: 0,
    };
    wasm_bindgen_futures::spawn_local(actor.run(receiver));
    ACTIVE_SYNC.with(|slot| {
        slot.borrow_mut()
            .replace(WalletSync::Running(handle.clone()))
    });
    handle.tick();
    Ok(())
}

pub(crate) async fn stop_wallet() -> Result<()> {
    let Some(active) = ACTIVE_SYNC.with(|slot| slot.borrow_mut().take()) else {
        return Ok(());
    };
    match active {
        WalletSync::NotConfigured => Ok(()),
        WalletSync::Running(active) => active.shutdown().await,
    }
}

pub(crate) fn wake() {
    ACTIVE_SYNC.with(|slot| {
        if let Some(WalletSync::Running(active)) = slot.borrow().as_ref() {
            active.log_changed();
        }
    });
}

impl SyncHandle {
    fn tick(&self) {
        let _ = self
            .sender
            .unbounded_send(Message::Tick { generation: None });
    }

    fn log_changed(&self) {
        let _ = self.sender.unbounded_send(Message::LogChanged);
    }

    async fn summary(&self) -> Result<SyncSummary> {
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
        if self.fatal_error.is_some() {
            return;
        }
        self.cycle_active = true;
        for server in &mut self.servers {
            if matches!(server.health, ServerHealth::Untrusted(_)) {
                continue;
            }
            if server
                .upload_retry_at
                .is_some_and(|deadline| deadline <= now)
            {
                server.upload_retry_at = None;
            }
            if server
                .next_list_at
                .is_some_and(|next_list_at| next_list_at > now)
            {
                continue;
            }
            server.needs_list = true;
        }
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
        if self.fatal_error.is_some() {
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
            if !self.servers[index].needs_list
                || self.servers[index].listing
                || self.in_flight_for(server_id) >= MAX_CONCURRENT_REQUESTS_PER_SERVER
            {
                continue;
            }
            let server = &mut self.servers[index];
            server.needs_list = false;
            server.listing = true;
            server.next_list_at = None;
            if !matches!(
                server.health,
                ServerHealth::Healthy | ServerHealth::Unavailable(_)
            ) {
                server.health = ServerHealth::Checking;
            }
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
            if server.upload_retry_at.is_some()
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
                self.server_mut(server_id)?.listing = false;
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
                    ServerHealth::Untrusted(_)
                ) {
                    return Ok(());
                }
                match completion.result {
                    Ok(NetworkOutput::Upload) => self.finish_upload(server_id, blob_id)?,
                    Ok(_) => bail!("An upload request completed with the wrong response type"),
                    Err(error) => {
                        let failure = transport_failure(error)?;
                        if let SyncServerFailureReason::Http { status: 403 | 413 } = failure.reason
                        {
                            let server = self.server_mut(server_id)?;
                            server.whitelist_pending =
                                failure.reason == (SyncServerFailureReason::Http { status: 403 });
                            server.quota_exceeded =
                                failure.reason == (SyncServerFailureReason::Http { status: 413 });
                            server.upload_retry_at = Some(now + SYNC_INTERVAL);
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
                    ServerHealth::Untrusted(_)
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
        let server = self.server_mut(server_id)?;
        if fully_backed_up {
            server.whitelist_pending = false;
            server.quota_exceeded = false;
            server.upload_retry_at = None;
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
        server.whitelist_pending = false;
        server.last_confirmed_at_ms = Some(created_at_ms);
        let listed = server
            .inventory
            .as_mut()
            .context("An upload completed before the server inventory was loaded")?;
        listed.insert(
            blob_id,
            ListedBlob {
                blob_id,
                created_at_ms,
                size_bytes,
            },
        );
        if local_sizes.iter().all(|(id, size)| {
            listed
                .get(id)
                .is_some_and(|remote| remote.size_bytes == *size)
        }) {
            server.quota_exceeded = false;
            server.upload_retry_at = None;
        }
        Ok(())
    }

    async fn finish_download(
        &mut self,
        server_id: ServerId,
        blob_id: BlobId,
        encrypted: Vec<u8>,
    ) -> Result<()> {
        if crate::sync::blob_id(&encrypted) != blob_id {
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
                tracing::warn!(
                    target: "moksha_engine",
                    blob_id = %format_blob_id(&blob_id),
                    "Skipped a synchronized blob addressed to another document"
                );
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
        server.health = ServerHealth::Checking;
        server.needs_list = true;
        Ok(())
    }

    fn mark_unavailable(
        &mut self,
        server_id: ServerId,
        failure: TransportFailure,
        now: Instant,
    ) -> Result<()> {
        tracing::warn!(
            target: "moksha_engine",
            server_id = %format_server_id(server_id),
            error = %failure,
            "A synchronization server is unavailable"
        );
        self.server_mut(server_id)?.record_unavailable(
            SyncServerFailure {
                reason: failure.reason,
                message: failure.message,
            },
            now,
            RETRY_RECHECK_INTERVAL,
        )?;
        Ok(())
    }

    fn mark_untrusted(&mut self, server_id: ServerId, failure: SyncServerFailure) -> Result<()> {
        tracing::error!(
            target: "moksha_engine",
            server_id = %format_server_id(server_id),
            error = %failure.message,
            "A synchronization server violated the content-addressed protocol"
        );
        self.server_mut(server_id)?.record_untrusted(failure);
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
        if let Some(error) = &self.fatal_error {
            return SyncSummary::Failed {
                error: error.clone(),
            };
        }
        if !self.servers.iter().any(|server| server.checked) {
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
        tracing::error!(target: "moksha_engine", %error, "Wallet synchronization stopped");
        self.fatal_error = Some(error);
        self.cycle_active = false;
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
                .any(|server| server.configured.id == server_id && server.listing),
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
        self.servers
            .iter_mut()
            .find(|server| server.configured.id == server_id)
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
        self.cycle_active = false;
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
        loop {
            let event = if pending.is_empty() {
                ActorEvent::Message(receiver.next().await)
            } else {
                futures::select_biased! {
                    message = receiver.next().fuse() => ActorEvent::Message(message),
                    completion = pending.next().fuse() => ActorEvent::Network(completion),
                }
            };
            match event {
                ActorEvent::Message(Some(Message::Tick { generation })) => {
                    if generation.is_some_and(|generation| generation != self.timer_generation) {
                        continue;
                    }
                    self.begin_cycle(Instant::now());
                }
                ActorEvent::Message(Some(Message::LogChanged)) => {
                    self.cycle_active = true;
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
            if self.fatal_error.is_none() {
                if let Err(error) = self.fill_requests(&mut pending) {
                    self.fail_local("Could not prepare wallet synchronization", error);
                    pending.clear();
                }
            }
            if self.cycle_active && pending.is_empty() && self.fatal_error.is_none() {
                self.cycle_active = false;
                self.emit_summary();
                if let Err(error) = self.schedule_tick(self.next_tick_delay(Instant::now())) {
                    self.fail_local("Could not schedule wallet synchronization", error);
                }
            }
        }
    }

    fn next_tick_delay(&self, now: Instant) -> Duration {
        self.servers
            .iter()
            .flat_map(|server| {
                [server.next_list_at, server.upload_retry_at]
                    .into_iter()
                    .flatten()
            })
            .map(|next_list_at| next_list_at.saturating_duration_since(now))
            .min()
            .unwrap_or(SYNC_INTERVAL)
            .min(SYNC_INTERVAL)
    }

    fn schedule_tick(&mut self, delay: Duration) -> Result<()> {
        self.timer_generation = self
            .timer_generation
            .checked_add(1)
            .context("The sync timer generation overflowed")?;
        let generation = self.timer_generation;
        let sender = self.sender.clone();
        wasm_bindgen_futures::spawn_local(async move {
            futures_timer::Delay::new(delay).await;
            let Some(sender) = sender.upgrade() else {
                return;
            };
            let _ = sender.unbounded_send(Message::Tick {
                generation: Some(generation),
            });
        });
        Ok(())
    }
}

enum ActorEvent {
    Message(Option<Message>),
    Network(Option<NetworkCompletion>),
}

fn format_server_id(server_id: ServerId) -> String {
    format_blob_id(&server_id.0)
}

async fn post_bytes(url: &str, body: &[u8]) -> std::result::Result<(), TransportFailure> {
    let options = web_sys::RequestInit::new();
    options.set_method("POST");
    let body = js_sys::Uint8Array::from(body);
    options.set_body(&body);
    let request = web_sys::Request::new_with_str_and_init(url, &options).map_err(|error| {
        TransportFailure::new(
            SyncServerFailureReason::InvalidResponse,
            format!("{error:?}"),
        )
    })?;
    fetch(request).await?;
    Ok(())
}

async fn get_text(url: &str) -> std::result::Result<String, TransportFailure> {
    let request = web_sys::Request::new_with_str(url).map_err(|error| {
        TransportFailure::new(
            SyncServerFailureReason::InvalidResponse,
            format!("{error:?}"),
        )
    })?;
    let response = fetch(request).await?;
    let text = response.text().map_err(|error| {
        TransportFailure::new(
            SyncServerFailureReason::InvalidResponse,
            format!("{error:?}"),
        )
    })?;
    let text = JsFuture::from(text).await.map_err(|error| {
        TransportFailure::new(
            SyncServerFailureReason::Network,
            format!("Could not read the response body from {url}: {error:?}"),
        )
    })?;
    text.as_string().ok_or_else(|| {
        TransportFailure::new(
            SyncServerFailureReason::InvalidResponse,
            format!("{url} did not return text"),
        )
    })
}

async fn get_bytes(url: &str) -> std::result::Result<Vec<u8>, TransportFailure> {
    let request = web_sys::Request::new_with_str(url).map_err(|error| {
        TransportFailure::new(
            SyncServerFailureReason::InvalidResponse,
            format!("{error:?}"),
        )
    })?;
    let response = fetch(request).await?;
    let buffer = response.array_buffer().map_err(|error| {
        TransportFailure::new(
            SyncServerFailureReason::InvalidResponse,
            format!("{error:?}"),
        )
    })?;
    let buffer = JsFuture::from(buffer).await.map_err(|error| {
        TransportFailure::new(
            SyncServerFailureReason::Network,
            format!("Could not read the response body from {url}: {error:?}"),
        )
    })?;
    Ok(js_sys::Uint8Array::new(&buffer).to_vec())
}

async fn fetch(
    request: web_sys::Request,
) -> std::result::Result<web_sys::Response, TransportFailure> {
    let url = request.url();
    let response = crate::deadline::within("the sync server request", REQUEST_DEADLINE, async {
        let scope = js_sys::global()
            .dyn_into::<web_sys::WorkerGlobalScope>()
            .map_err(|_| anyhow::anyhow!("The engine is not running in a Worker"))?;
        JsFuture::from(scope.fetch_with_request(&request))
            .await
            .map_err(js_error)?
            .dyn_into::<web_sys::Response>()
            .map_err(|_| anyhow::anyhow!("{url} did not return an HTTP response"))
    })
    .await
    .map_err(|error| TransportFailure::new(SyncServerFailureReason::Timeout, error.to_string()))?
    .map_err(|error| {
        TransportFailure::new(
            SyncServerFailureReason::Network,
            format!("Could not reach {url}: {error:#}"),
        )
    })?;
    if !response.ok() {
        return Err(TransportFailure::new(
            SyncServerFailureReason::Http {
                status: response.status(),
            },
            format!("{url} answered with HTTP {}", response.status()),
        ));
    }
    Ok(response)
}

fn js_error(error: JsValue) -> anyhow::Error {
    anyhow::anyhow!("{error:?}")
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod browser_tests_contract;
