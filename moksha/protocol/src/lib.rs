#[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
compile_error!("moksha-protocol only supports wasm32-unknown-unknown");

use getrandom as _;

use anyhow::{Context as _, Result};
use libp2p::Multiaddr;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::fmt;
use std::str::FromStr;
use swap_bob::logging::TauriLogEvent;
use swap_bob::progress::{LockBitcoinDetails, TauriSwapProgressEventWrapper};
use swap_p2p::protocols::quote::BidQuote;
use typeshare::typeshare;
use uuid::Uuid;

#[cfg(test)]
wasm_bindgen_test::wasm_bindgen_test_configure!(run_in_dedicated_worker);

#[typeshare]
#[derive(Debug, Deserialize)]
pub struct CommandRequest {
    pub request_id: String,
    pub command: Command,
}

#[typeshare]
#[derive(Debug, Deserialize)]
#[serde(tag = "cmd", content = "args", rename_all = "snake_case")]
pub enum Command {
    SetupWallet {
        esplora_urls: Vec<String>,
        #[typeshare(serialized_as = "Vec<String>")]
        sync_servers: SyncServerUrls,
        network: BitcoinNetwork,
        #[typeshare(serialized_as = "number")]
        monero_double_spend_safe_confirmations: u64,
        #[serde(default)]
        enable_apollo: bool,
        remembered_wallet: Option<String>,
    },
    ResolveSetup {
        request_id: String,
        response: WalletSetupResponse,
    },
    ResolveCaptcha {
        request_id: String,
        token: Option<String>,
    },
    SyncWallet,
    FullScanWallet,
    ValidateMoneroAddress {
        address: String,
        network: BitcoinNetwork,
    },
    ValidateBitcoinAddress {
        address: String,
        network: BitcoinNetwork,
    },
    EstimateBitcoinLock {
        query_id: String,
        purpose: BitcoinLockEstimatePurpose,
        input: BitcoinLockAmountInput,
    },
    SubscribeMaker {
        maker: Vec<MakerMultiaddr>,
        #[serde(default)]
        quote_url: Option<String>,
    },
    SolveCaptcha {
        maker: Vec<MakerMultiaddr>,
    },
    StartSwap {
        maker: Vec<MakerMultiaddr>,
        monero_nodes: Vec<MoneroNodeUrl>,
        #[typeshare(serialized_as = "number")]
        btc_sats: u64,
        monero_receive_address: String,
        #[serde(default)]
        bitcoin_refund_address: Option<String>,
        #[serde(default)]
        website_origin: Option<String>,
    },
    ResolveSwapStart {
        request_id: String,
        response: SwapStartResponse,
    },
    ListResumableSwaps,
    ListPastSwaps {
        limit: u32,
        offset: u32,
    },
    ListWalletTransactions,
    ResumeSwap {
        swap_id: String,
        monero_nodes: Vec<String>,
    },
    ResumeAllSwaps {
        monero_nodes: Vec<String>,
    },
    ListSwapDrivers,
    ResolveApproval {
        request_id: String,
        accept: bool,
    },
    CancelSwap {
        swap_id: String,
        disable_auto_resume: bool,
    },
    MemoryUsage,
    SyncSummary,
    GetSeedPhrase {
        query_id: String,
    },
    ExportWalletBackup {
        query_id: String,
        network: BitcoinNetwork,
        fingerprint: String,
    },
    MoneroScannerWorkload,
    ApolloStatus,
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CommandName {
    SetupWallet,
    ResolveSetup,
    ResolveCaptcha,
    SyncWallet,
    FullScanWallet,
    ValidateMoneroAddress,
    ValidateBitcoinAddress,
    EstimateBitcoinLock,
    SubscribeMaker,
    SolveCaptcha,
    StartSwap,
    ResolveSwapStart,
    ListResumableSwaps,
    ListPastSwaps,
    ListWalletTransactions,
    ResumeSwap,
    ResumeAllSwaps,
    ListSwapDrivers,
    ResolveApproval,
    CancelSwap,
    MemoryUsage,
    SyncSummary,
    GetSeedPhrase,
    ExportWalletBackup,
    MoneroScannerWorkload,
    ApolloStatus,
}

impl Command {
    pub fn name(&self) -> CommandName {
        match self {
            Self::SetupWallet { .. } => CommandName::SetupWallet,
            Self::ResolveSetup { .. } => CommandName::ResolveSetup,
            Self::ResolveCaptcha { .. } => CommandName::ResolveCaptcha,
            Self::SyncWallet => CommandName::SyncWallet,
            Self::FullScanWallet => CommandName::FullScanWallet,
            Self::ValidateMoneroAddress { .. } => CommandName::ValidateMoneroAddress,
            Self::ValidateBitcoinAddress { .. } => CommandName::ValidateBitcoinAddress,
            Self::EstimateBitcoinLock { .. } => CommandName::EstimateBitcoinLock,
            Self::SubscribeMaker { .. } => CommandName::SubscribeMaker,
            Self::SolveCaptcha { .. } => CommandName::SolveCaptcha,
            Self::StartSwap { .. } => CommandName::StartSwap,
            Self::ResolveSwapStart { .. } => CommandName::ResolveSwapStart,
            Self::ListResumableSwaps => CommandName::ListResumableSwaps,
            Self::ListPastSwaps { .. } => CommandName::ListPastSwaps,
            Self::ListWalletTransactions => CommandName::ListWalletTransactions,
            Self::ResumeSwap { .. } => CommandName::ResumeSwap,
            Self::ResumeAllSwaps { .. } => CommandName::ResumeAllSwaps,
            Self::ListSwapDrivers => CommandName::ListSwapDrivers,
            Self::ResolveApproval { .. } => CommandName::ResolveApproval,
            Self::CancelSwap { .. } => CommandName::CancelSwap,
            Self::MemoryUsage => CommandName::MemoryUsage,
            Self::SyncSummary => CommandName::SyncSummary,
            Self::GetSeedPhrase { .. } => CommandName::GetSeedPhrase,
            Self::ExportWalletBackup { .. } => CommandName::ExportWalletBackup,
            Self::MoneroScannerWorkload => CommandName::MoneroScannerWorkload,
            Self::ApolloStatus => CommandName::ApolloStatus,
        }
    }
}

impl std::fmt::Display for CommandName {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let name = match self {
            Self::SetupWallet => "setup_wallet",
            Self::ResolveSetup => "resolve_setup",
            Self::ResolveCaptcha => "resolve_captcha",
            Self::SyncWallet => "sync_wallet",
            Self::FullScanWallet => "full_scan_wallet",
            Self::ValidateMoneroAddress => "validate_monero_address",
            Self::ValidateBitcoinAddress => "validate_bitcoin_address",
            Self::EstimateBitcoinLock => "estimate_bitcoin_lock",
            Self::SubscribeMaker => "subscribe_maker",
            Self::SolveCaptcha => "solve_captcha",
            Self::StartSwap => "start_swap",
            Self::ResolveSwapStart => "resolve_swap_start",
            Self::ListResumableSwaps => "list_resumable_swaps",
            Self::ListPastSwaps => "list_past_swaps",
            Self::ListWalletTransactions => "list_wallet_transactions",
            Self::ResumeSwap => "resume_swap",
            Self::ResumeAllSwaps => "resume_all_swaps",
            Self::ListSwapDrivers => "list_swap_drivers",
            Self::ResolveApproval => "resolve_approval",
            Self::CancelSwap => "cancel_swap",
            Self::MemoryUsage => "memory_usage",
            Self::SyncSummary => "sync_summary",
            Self::GetSeedPhrase => "get_seed_phrase",
            Self::ExportWalletBackup => "export_wallet_backup",
            Self::MoneroScannerWorkload => "monero_scanner_workload",
            Self::ApolloStatus => "apollo_status",
        };

        formatter.write_str(name)
    }
}

#[typeshare]
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BitcoinNetwork {
    Mainnet,
    Testnet,
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BitcoinLockEstimatePurpose {
    Entered,
    Min,
    Max,
    Quarter,
    Half,
    ThreeQuarters,
}

#[typeshare]
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(tag = "type", content = "content")]
pub enum BitcoinLockAmountInput {
    Entered {
        #[typeshare(serialized_as = "number")]
        entered_sats: u64,
    },
    Locked {
        #[typeshare(serialized_as = "number")]
        lock_sats: u64,
    },
}

#[typeshare]
#[derive(Debug, Serialize)]
pub struct BitcoinLockAmountEstimate {
    pub query_id: String,
    pub purpose: BitcoinLockEstimatePurpose,
    #[typeshare(serialized_as = "number")]
    pub entered_sats: u64,
    #[typeshare(serialized_as = "number")]
    pub lock_sats: u64,
    #[typeshare(serialized_as = "number")]
    pub fee_sats: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[typeshare(serialized_as = "Option<number>")]
    pub apollo_fee_sats: Option<u64>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(try_from = "Vec<String>")]
pub struct SyncServerUrls(Vec<SyncServerUrl>);

#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd)]
struct SyncServerUrl(String);

impl SyncServerUrls {
    pub fn into_urls(self) -> Vec<String> {
        self.0.into_iter().map(|url| url.0).collect()
    }
}

impl TryFrom<Vec<String>> for SyncServerUrls {
    type Error = anyhow::Error;

    fn try_from(values: Vec<String>) -> Result<Self> {
        let mut seen = BTreeSet::new();
        let mut urls = Vec::with_capacity(values.len());
        for value in values {
            let url = SyncServerUrl::try_from(value)?;
            anyhow::ensure!(
                seen.insert(url.clone()),
                "A sync server URL is configured more than once: {}",
                url.0
            );
            urls.push(url);
        }
        Ok(Self(urls))
    }
}

impl TryFrom<String> for SyncServerUrl {
    type Error = anyhow::Error;

    fn try_from(value: String) -> Result<Self> {
        let value = value.trim();
        anyhow::ensure!(!value.is_empty(), "A sync server URL is empty");
        let (_, authority_and_path) = value
            .split_once("://")
            .context("A sync server URL must contain an authority")?;
        let raw_authority = authority_and_path
            .split(['/', '?', '#'])
            .next()
            .context("A sync server URL has no authority")?;
        anyhow::ensure!(
            !raw_authority.contains('@'),
            "A sync server URL must not contain user information"
        );
        let url = url::Url::parse(value).context("Not a valid sync server URL")?;
        anyhow::ensure!(
            matches!(url.scheme(), "http" | "https"),
            "A sync server URL must use http or https"
        );
        anyhow::ensure!(url.host().is_some(), "A sync server URL has no host");
        anyhow::ensure!(
            url.username().is_empty() && url.password().is_none(),
            "A sync server URL must not contain user information"
        );
        anyhow::ensure!(
            url.query().is_none(),
            "A sync server URL must not contain a query string"
        );
        anyhow::ensure!(
            url.fragment().is_none(),
            "A sync server URL must not contain a fragment"
        );

        Ok(Self(url.as_str().trim_end_matches('/').to_owned()))
    }
}

#[typeshare(serialized_as = "string")]
#[derive(Clone, Debug, Deserialize)]
#[serde(try_from = "String")]
pub struct MoneroNodeUrl(url::Url);

impl MoneroNodeUrl {
    pub fn as_str(&self) -> &str {
        self.0.as_str()
    }
}

impl TryFrom<String> for MoneroNodeUrl {
    type Error = anyhow::Error;

    fn try_from(value: String) -> Result<Self> {
        let url = url::Url::parse(&value).context("Not a valid URL")?;

        if !matches!(url.scheme(), "http" | "https") {
            anyhow::bail!("A Monero node URL must use http or https");
        }

        Ok(Self(url))
    }
}

impl fmt::Display for MoneroNodeUrl {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}", self.0)
    }
}

#[typeshare(serialized_as = "string")]
#[derive(Clone, Debug, Deserialize)]
#[serde(try_from = "String")]
pub struct MakerMultiaddr(Multiaddr);

impl MakerMultiaddr {
    pub fn as_multiaddr(&self) -> &Multiaddr {
        &self.0
    }
}

impl TryFrom<String> for MakerMultiaddr {
    type Error = libp2p::multiaddr::Error;

    fn try_from(value: String) -> std::result::Result<Self, Self::Error> {
        Multiaddr::from_str(&value).map(Self)
    }
}

impl fmt::Display for MakerMultiaddr {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}", self.0)
    }
}

impl Serialize for MakerMultiaddr {
    fn serialize<S>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum ResumableSwap {
    Ready(ReadyResumableSwap),
    Blocked(BlockedResumableSwap),
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ReadyResumableSwap {
    pub swap_id: String,
    #[typeshare(serialized_as = "number")]
    pub btc_amount: u64,
    #[typeshare(serialized_as = "number")]
    pub xmr_amount: u64,
    #[typeshare(serialized_as = "number")]
    pub btc_lock_fee: u64,
    pub cancel_timelock: u32,
    pub punish_timelock: u32,
    pub state_name: String,
    pub updated_at: String,
    pub warnings: Vec<StorageWarning>,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct BlockedResumableSwap {
    pub swap_id: Option<String>,
    pub key_class: StorageKeyClass,
    pub reason: StorageIssueReason,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct PastSwapsPage {
    pub swaps: Vec<PastSwapRow>,
    pub offset: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_offset: Option<u32>,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum PastSwapRow {
    Readable(PastSwap),
    Unreadable(UnreadablePastSwap),
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct UnreadablePastSwap {
    pub swap_id: String,
    #[typeshare(serialized_as = "number")]
    pub finished_at_micros: i64,
    pub error: String,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct PastSwap {
    pub swap_id: String,
    #[typeshare(serialized_as = "number")]
    pub btc_amount: u64,
    #[typeshare(serialized_as = "number")]
    pub xmr_amount: u64,
    pub state_name: String,
    #[typeshare(serialized_as = "number")]
    pub finished_at_micros: i64,
    pub transactions: Vec<SwapTransaction>,
    pub monero_receive_address: String,
    pub states: Vec<SwapStateEntry>,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct SwapStateEntry {
    pub state_name: String,
    #[typeshare(serialized_as = "number")]
    pub entered_at_micros: i64,
}

#[typeshare]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub enum SwapTransactionKind {
    BitcoinLock,
    MoneroLock,
    MoneroRedeem,
    BitcoinCancel,
    BitcoinRefund,
    BitcoinPartialRefund,
    BitcoinEarlyRefund,
    BitcoinAmnesty,
    BitcoinWithhold,
    BitcoinMercy,
}

impl SwapTransactionKind {
    pub fn is_bitcoin(self) -> bool {
        !matches!(self, Self::MoneroLock | Self::MoneroRedeem)
    }
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct SwapTransaction {
    pub kind: SwapTransactionKind,
    pub txid: String,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct WalletTransaction {
    pub txid: String,
    #[typeshare(serialized_as = "number")]
    pub received_sats: u64,
    #[typeshare(serialized_as = "number")]
    pub sent_sats: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[typeshare(serialized_as = "Option<number>")]
    pub fee_sats: Option<u64>,
    pub confirmation: WalletTransactionConfirmation,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub swap: Option<WalletTransactionSwap>,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum WalletTransactionConfirmation {
    Confirmed {
        height: u32,
        #[typeshare(serialized_as = "number")]
        time: u64,
    },
    Unconfirmed {
        #[serde(skip_serializing_if = "Option::is_none")]
        #[typeshare(serialized_as = "Option<number>")]
        last_seen: Option<u64>,
    },
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct WalletTransactionSwap {
    pub swap_id: String,
    pub kind: SwapTransactionKind,
    #[typeshare(serialized_as = "number")]
    pub btc_amount: u64,
    #[typeshare(serialized_as = "number")]
    pub xmr_amount: u64,
    pub state_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[typeshare(serialized_as = "Option<number>")]
    pub finished_at_micros: Option<i64>,
    pub transactions: Vec<SwapTransaction>,
    pub monero_receive_address: String,
    pub states: Vec<SwapStateEntry>,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct StorageWarning {
    pub key_class: StorageKeyClass,
    pub reason: StorageIssueReason,
}

#[typeshare]
#[derive(Clone, Copy, Debug, Ord, PartialOrd, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum StorageKeyClass {
    DocumentKey,
    MakerPeer,
    MoneroAddress,
    TransferProof,
    AutoResume,
    ApolloProgress,
    StateEntry,
    PeerAddress,
}

#[typeshare]
#[derive(Clone, Copy, Debug, Ord, PartialOrd, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum StorageIssueReason {
    MalformedKey,
    InvalidValue,
    ConcurrentValues,
    AmbiguousStamp,
    InvalidState,
}

#[typeshare]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SwapDriverKind {
    Start,
    Resume,
}

#[typeshare]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SwapDriverPhase {
    Initiating,
    Running,
    WaitingRetry,
    Stopping,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct SwapDriverSnapshot {
    pub swap_id: String,
    pub kind: SwapDriverKind,
    pub flow_id: Option<String>,
    pub phase: SwapDriverPhase,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct SwapDriverTransition {
    pub swap_id: String,
    pub kind: SwapDriverKind,
    pub flow_id: Option<String>,
    pub transition: SwapDriverTransitionKind,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum SwapDriverTransitionKind {
    Started,
    Running,
    WaitingRetry,
    Stopping,
    Completed,
    Cancelled,
    StoppedBeforeLock {
        kind: SwapSetupErrorKind,
    },
    Failed {
        error: String,
        kind: SwapSetupErrorKind,
    },
}

#[typeshare]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WalletOperationKind {
    Setup,
    Sync,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum WalletOperationOutcome {
    Completed,
    Failed { error: String },
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct WalletOperationCompletion {
    pub operation: WalletOperationKind,
    pub outcome: WalletOperationOutcome,
}

#[typeshare]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct WalletOperationStarted {
    pub operation: WalletOperationKind,
}

#[typeshare]
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum SyncSummary {
    NotConfigured,
    Checking,
    Configured(ConfiguredSyncSummary),
    Failed { error: String },
}

#[typeshare]
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct ConfiguredSyncSummary {
    pub servers: Vec<SyncServerSummary>,
    pub startup: SyncStartupCoverage,
    pub rows: Vec<SyncChangeset>,
}

#[typeshare]
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct SyncStartupCoverage {
    pub confirmed_targets: u32,
    pub configured_targets: u32,
    pub missing_targets: u32,
    pub unconfirmed_targets: u32,
}

#[typeshare]
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct SyncServerSummary {
    pub whitelist_pending: bool,
    pub quota_exceeded: bool,
    pub server_id: String,
    pub url: String,
    pub health: SyncServerHealth,
    pub startup: SyncStartupTargetState,
}

#[typeshare]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub enum SyncStartupTargetState {
    Confirmed,
    Missing,
    Unconfirmed,
}

#[typeshare]
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum SyncServerHealth {
    Checking {
        last_confirmation: SyncLastConfirmation,
    },
    Healthy {
        #[typeshare(serialized_as = "number")]
        confirmed_at_ms: i64,
    },
    Unavailable {
        failure: SyncServerFailure,
        retry_attempt: u32,
        #[typeshare(serialized_as = "number")]
        retry_in_ms: u64,
        last_confirmation: SyncLastConfirmation,
    },
    Untrusted {
        failure: SyncServerFailure,
        last_confirmation: SyncLastConfirmation,
    },
}

#[typeshare]
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum SyncLastConfirmation {
    Never,
    At {
        #[typeshare(serialized_as = "number")]
        confirmed_at_ms: i64,
    },
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct SyncServerFailure {
    pub reason: SyncServerFailureReason,
    pub message: String,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum SyncServerFailureReason {
    Timeout,
    Network,
    Http { status: u16 },
    InvalidResponse,
    InvalidInventory,
    Integrity,
    InconsistentSize,
    ListedBlobMissing,
}

#[typeshare]
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct SyncChangeset {
    pub blob_id: String,
    #[typeshare(serialized_as = "number")]
    pub created_at_ms: i64,
    #[typeshare(serialized_as = "number")]
    pub encrypted_size_bytes: u64,
    pub local: SyncLocalState,
    pub replicas: SyncReplicaCoverage,
    pub servers: Vec<SyncReplicaTarget>,
}

#[typeshare]
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum SyncLocalState {
    Missing {
        source_count: u32,
    },
    Downloading {
        from_server_id: String,
        source_count: u32,
    },
    Applied {
        authored_here: bool,
        received_remotely: bool,
    },
    Skipped,
}

#[typeshare]
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct SyncReplicaCoverage {
    pub confirmed_targets: u32,
    pub configured_targets: u32,
    pub missing_targets: u32,
    pub uploading_targets: u32,
    pub unconfirmed_targets: u32,
}

#[typeshare]
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct SyncReplicaTarget {
    pub server_id: String,
    pub state: SyncReplicaState,
}

#[typeshare]
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum SyncReplicaState {
    Present {
        #[typeshare(serialized_as = "number")]
        server_created_at_ms: i64,
        #[typeshare(serialized_as = "number")]
        confirmed_at_ms: i64,
    },
    Missing,
    Uploading,
    Unknown,
    Unavailable,
    Untrusted,
}

#[typeshare]
#[derive(Debug, Serialize)]
#[serde(tag = "channelName", content = "event")]
pub enum EngineEvent {
    CliLog(TauriLogEvent),
    WalletSetup(WalletSetupRequest),
    CaptchaChallenge(CaptchaChallenge),
    CaptchaFinished(CaptchaFinished),
    CaptchaRequestSettled {
        error: Option<String>,
    },
    SwapStart(SwapStartRequest),
    MakerSubscribed {
        maker: MakerMultiaddr,
        peer_id: String,
    },
    MakerQuote {
        peer_id: String,
        quote: BidQuote,
    },
    PeerConnection {
        peer_id: String,
        change: swap_p2p::observe::ConnectionChange,
    },
    PeerRedialScheduled {
        peer_id: String,
        next_dial_in_ms: f64,
    },
    QuotesProgress {
        peers: Vec<EnginePeerQuoteProgress>,
    },
    ResumableSwaps(Vec<ResumableSwap>),
    PastSwaps(PastSwapsPage),
    WalletTransactions(Vec<WalletTransaction>),
    SwapDrivers(Vec<SwapDriverSnapshot>),
    SwapDriverTransition(SwapDriverTransition),
    WalletOperationStarted(WalletOperationStarted),
    WalletOperationFinished(WalletOperationCompletion),
    WalletReady(WalletReady),
    BitcoinWalletStatus(BitcoinWalletStatus),
    BitcoinLockAmountEstimate(BitcoinLockAmountEstimate),
    SwapProgress(TauriSwapProgressEventWrapper),
    LockBitcoinApproval(LockBitcoinApproval),
    MemoryUsage(MemoryUsage),
    SyncSummary(SyncSummary),
    SeedPhrase(SeedPhrase),
    WalletBackup(WalletBackupExport),
    MoneroScannerWorkload(monero_wallet_ng::scanner::MoneroScannerWorkloadStatus),
    ApolloStatus(swap_bob::apollo::ApolloStatus),
    ApolloRecovered {
        #[typeshare(serialized_as = "Vec<string>")]
        swap_ids: Vec<Uuid>,
    },
    CommandDone {
        request_id: String,
        command: CommandName,
        error: Option<CommandFailure>,
    },
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CommandFailure {
    pub message: String,
    pub kind: SwapSetupErrorKind,
}

#[typeshare]
#[derive(Debug, Clone, Serialize)]
pub struct CaptchaChallenge {
    pub request_id: String,
    pub site_key: String,
    #[typeshare(serialized_as = "number")]
    pub timeout_secs: u64,
    pub required: bool,
    pub other_methods_running: bool,
}

#[typeshare]
#[derive(Debug, Clone, Serialize)]
pub struct CaptchaFinished {
    pub request_id: String,
    pub resolution: CaptchaResolution,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum CaptchaResolution {
    Verified,
    Failed(String),
    Cancelled,
}

#[typeshare]
#[derive(Debug, Serialize)]
pub struct EnginePeerQuoteProgress {
    pub peer_id: String,
    pub quote_status: swap_p2p::protocols::quotes_cached::QuoteStatus,
}

#[typeshare]
#[derive(Debug, Serialize)]
pub struct MemoryUsage {
    #[typeshare(serialized_as = "number")]
    pub bytes: u64,
}

#[typeshare]
#[derive(Serialize)]
pub struct SeedPhrase {
    pub query_id: String,
    pub seed: String,
}

#[typeshare]
#[derive(Serialize)]
pub struct WalletBackupExport {
    pub query_id: String,
    pub filename: String,
    pub archive: Vec<u8>,
}

impl std::fmt::Debug for WalletBackupExport {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("WalletBackupExport")
            .field("query_id", &self.query_id)
            .field("archive", &"[REDACTED]")
            .finish()
    }
}

impl std::fmt::Debug for SeedPhrase {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("SeedPhrase")
            .field("query_id", &self.query_id)
            .field("seed", &"[REDACTED]")
            .finish()
    }
}

#[typeshare]
#[derive(Debug, Serialize)]
pub struct SwapStartRequest {
    pub flow_id: String,
    pub request_id: Option<String>,
    pub step: SwapStartStep,
    pub answered: bool,
}

#[typeshare]
#[derive(Debug, Clone, Default, Serialize)]
pub struct SwapStartContext {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub website_origin: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bitcoin_refund_address: Option<String>,
}

#[typeshare]
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum SwapStartStep {
    Starting { swap_id: String },
    Approve {
        details: LockBitcoinDetails,
        context: SwapStartContext,
        #[typeshare(serialized_as = "number")]
        expiration_ts: u64,
        answer: Option<bool>,
    },
    Run { swap_id: String },
}

#[typeshare]
#[derive(Debug, Deserialize)]
#[serde(tag = "type", content = "content")]
pub enum SwapStartResponse {
    Approval(bool),
}

#[typeshare]
#[derive(Debug, Serialize)]
pub struct LockBitcoinApproval {
    pub request_id: String,
    pub details: LockBitcoinDetails,
    #[typeshare(serialized_as = "number")]
    pub expiration_ts: u64,
    pub answer: Option<bool>,
}

#[typeshare]
#[derive(Debug, Serialize)]
pub struct WalletSetupRequest {
    pub request_id: String,
    pub step: WalletSetupStep,
    pub answered: bool,
}

#[typeshare]
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum SeedChoiceError {
    InvalidSeedPhrase { message: String },
    InvalidBackup { message: String },
}

#[typeshare]
#[derive(Clone, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum WalletSetupStep {
    Introduction,
    ChooseSeed {
        wallets: Vec<RememberedWallet>,
    },
    SeedDetails {
        route: WalletSetupRoute,
        error: Option<SeedChoiceError>,
        wallets: Vec<RememberedWallet>,
    },
    BackupSeed {
        seed: String,
        first_wallet_setup: bool,
    },
}

impl std::fmt::Debug for WalletSetupStep {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Introduction => formatter.write_str("Introduction"),
            Self::ChooseSeed { wallets } => formatter
                .debug_struct("ChooseSeed")
                .field("wallets", &wallets.len())
                .finish(),
            Self::SeedDetails {
                route,
                error,
                wallets,
            } => formatter
                .debug_struct("SeedDetails")
                .field("route", route)
                .field("error", error)
                .field("wallets", &wallets.len())
                .finish(),
            Self::BackupSeed { .. } => formatter
                .debug_struct("BackupSeed")
                .field("seed", &"[REDACTED]")
                .finish(),
        }
    }
}

#[typeshare]
#[derive(Deserialize)]
#[serde(tag = "type", content = "content")]
pub enum WalletSetupResponse {
    Continue,
    Back,
    Restart,
    Route(WalletSetupRoute),
    Choice(WalletSetupChoice),
    BackupConfirmed(bool),
}

impl std::fmt::Debug for WalletSetupResponse {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Continue => formatter.write_str("Continue"),
            Self::Back => formatter.write_str("Back"),
            Self::Restart => formatter.write_str("Restart"),
            Self::Route(route) => formatter.debug_tuple("Route").field(route).finish(),
            Self::Choice(choice) => formatter.debug_tuple("Choice").field(choice).finish(),
            Self::BackupConfirmed(confirmed) => formatter
                .debug_tuple("BackupConfirmed")
                .field(confirmed)
                .finish(),
        }
    }
}

#[typeshare]
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum WalletSetupRoute {
    Open,
    New,
    Existing,
    Backup,
}

#[typeshare]
#[derive(Deserialize)]
#[serde(tag = "type", content = "content")]
pub enum WalletSetupChoice {
    Backup { archive: Vec<u8> },
    NewSeed,
    ExistingSeed { seed: Vec<String> },
    StoredSeed { id: String },
    ForgetSeed { id: String },
}

impl std::fmt::Debug for WalletSetupChoice {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Backup { .. } => formatter.write_str("Backup { archive: [REDACTED] }"),
            Self::NewSeed => formatter.write_str("NewSeed"),
            Self::ExistingSeed { .. } => formatter
                .debug_struct("ExistingSeed")
                .field("seed", &"[REDACTED]")
                .finish(),
            Self::StoredSeed { id } => formatter
                .debug_struct("StoredSeed")
                .field("id", id)
                .finish(),
            Self::ForgetSeed { id } => formatter
                .debug_struct("ForgetSeed")
                .field("id", id)
                .finish(),
        }
    }
}

#[typeshare]
#[derive(Debug, Serialize)]
pub struct WalletReady {
    pub fingerprint: String,
    pub mnemonic: String,
    pub address: String,
    pub network: String,
    pub peer_id: String,
}

#[typeshare]
#[derive(Debug, Serialize)]
pub struct BitcoinWalletStatus {
    #[typeshare(serialized_as = "number")]
    pub confirmed_sats: u64,
    #[typeshare(serialized_as = "number")]
    pub pending_sats: u64,
    #[typeshare(serialized_as = "number")]
    pub max_giveable_sats: u64,
    #[typeshare(serialized_as = "number")]
    pub max_giveable_fee_sats: u64,
    pub chain_height: u32,
    pub address: String,
}

pub trait Emitter {
    fn emit(&self, event: EngineEvent);
}

#[typeshare]
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct RememberedWallet {
    pub id: String,
    pub created_at_ms: f64,
}

#[typeshare]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub enum SwapSetupErrorKind {
    MakerUnavailable,
    MakerIncompatible,
    AmountNotAccepted,
    InsufficientBitcoin,
    CaptchaFailed,
    InvalidAddress,
    WalletBusy,
    OfferExpired,
    SetupInterrupted,
    ExtensionDisconnected,
    Other,
}

#[cfg(test)]
mod tests;
