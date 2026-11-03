use crate::seeds::RememberedWallet;
use anyhow::{anyhow, bail, ensure, Context as _, Result};
use core::time::Duration;
use futures::channel::oneshot;
use libp2p::Multiaddr;
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::collections::{BTreeSet, HashMap};
use std::fmt;
use std::str::FromStr;
use swap_bob::logging::TauriLogEvent;
use swap_bob::progress::{
    LockBitcoinDetails, SwapProgressEmitter, TauriSwapProgressEvent, TauriSwapProgressEventWrapper,
};
use swap_p2p::protocols::quote::BidQuote;
use typeshare::typeshare;
use uuid::Uuid;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use web_sys::DedicatedWorkerGlobalScope;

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
        monero_nodes: Vec<MoneroNodeUrl>,
    },
    ResumeAllSwaps {
        monero_nodes: Vec<MoneroNodeUrl>,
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
    pub(crate) fn name(&self) -> CommandName {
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

impl From<BitcoinNetwork> for bdk_wallet::bitcoin::Network {
    fn from(network: BitcoinNetwork) -> Self {
        match network {
            BitcoinNetwork::Mainnet => Self::Bitcoin,
            BitcoinNetwork::Testnet => Self::Testnet,
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(try_from = "Vec<String>")]
pub struct SyncServerUrls(Vec<SyncServerUrl>);

#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd)]
struct SyncServerUrl(String);

impl SyncServerUrls {
    pub(crate) fn into_urls(self) -> Vec<String> {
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
    pub(crate) fn as_str(&self) -> &str {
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
    pub(crate) fn as_multiaddr(&self) -> &Multiaddr {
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
    pub swaps: Vec<PastSwap>,
    pub offset: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_offset: Option<u32>,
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
    pub(crate) fn is_bitcoin(self) -> bool {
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
    Failed {
        error: String,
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
    CaptchaAvailable {
        peer_id: String,
    },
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
        error: Option<String>,
    },
}

#[typeshare]
#[derive(Debug, Clone, Serialize)]
pub struct CaptchaChallenge {
    pub request_id: String,
    pub site_key: String,
    #[typeshare(serialized_as = "number")]
    pub timeout_secs: u64,
    pub required: bool,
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

pub(crate) fn memory_usage() -> MemoryUsage {
    const PAGE_BYTES: u64 = 64 * 1024;

    let pages = core::arch::wasm32::memory_size::<0>() as u64;

    MemoryUsage {
        bytes: pages * PAGE_BYTES,
    }
}

pub(crate) fn error_chain(error: &anyhow::Error) -> String {
    format!("{error:#}")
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

#[cfg(test)]
mod channel_tests {
    use super::{
        error_chain, resolve_captcha, BitcoinLockAmountEstimate, BitcoinLockEstimatePurpose,
        BlockedResumableSwap, CaptchaChallenge, CaptchaFinished, Command, CommandName,
        CommandRequest, ConfiguredSyncSummary, EngineEvent, PastSwap, PastSwapsPage,
        ReadyResumableSwap, ResumableSwap, SeedChoiceError, SeedPhrase, StorageIssueReason,
        StorageKeyClass, StorageWarning, SwapDriverKind, SwapDriverPhase, SwapDriverSnapshot,
        SwapDriverTransition, SwapDriverTransitionKind, SwapStartContext, SwapStartRequest,
        SwapStartStep, SwapTransaction, SwapTransactionKind, SyncChangeset, SyncLastConfirmation,
        SyncLocalState, SyncReplicaCoverage, SyncReplicaState, SyncReplicaTarget,
        SyncServerFailure, SyncServerFailureReason, SyncServerHealth, SyncServerSummary,
        SyncStartupCoverage, SyncStartupTargetState, SyncSummary, WalletOperationCompletion,
        WalletOperationKind, WalletOperationOutcome, WalletOperationStarted, WalletSetupChoice,
        WalletSetupResponse, WalletSetupRoute, WalletSetupStep, WalletTransaction,
        WalletTransactionConfirmation, WalletTransactionSwap, PENDING_CAPTCHAS,
    };

    const SEED: &str = "sensitive seed words must never be logged";

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn captcha_messages_have_a_correlated_wire_shape() {
        let request = serde_json::from_value::<CommandRequest>(serde_json::json!({
            "request_id": "0ed86fc4-7ca7-4595-bbe7-e439641f5c8d",
            "command": {
                "cmd": "resolve_captcha",
                "args": {
                    "request_id": "captcha-request",
                    "token": "single-use-token"
                }
            }
        }))
        .expect("a CAPTCHA response should deserialize");
        let Command::ResolveCaptcha { request_id, token } = request.command else {
            panic!("the request should resolve a CAPTCHA")
        };
        assert_eq!(request_id, "captcha-request");
        assert_eq!(token.as_deref(), Some("single-use-token"));
        assert_eq!(
            serde_json::to_value(EngineEvent::CaptchaChallenge(CaptchaChallenge {
                request_id: "captcha-request".to_owned(),
                site_key: "site-key".to_owned(),
                timeout_secs: 120,
                required: true,
            }))
            .expect("the CAPTCHA challenge should serialize"),
            serde_json::json!({
                "channelName": "CaptchaChallenge",
                "event": {
                    "request_id": "captcha-request",
                    "site_key": "site-key",
                    "timeout_secs": 120,
                    "required": true
                }
            })
        );
        assert_eq!(
            serde_json::to_value(EngineEvent::CaptchaFinished(CaptchaFinished {
                request_id: "captcha-request".to_owned(),
                resolution: super::CaptchaResolution::Verified,
            }))
            .expect("the CAPTCHA result should serialize"),
            serde_json::json!({
                "channelName": "CaptchaFinished",
                "event": {
                    "request_id": "captcha-request",
                    "resolution": { "type": "Verified" }
                }
            })
        );
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn late_captcha_responses_are_harmless() {
        let request_id = "expired-captcha";
        let answer = PENDING_CAPTCHAS.with(|pending| pending.park(request_id.to_owned()));
        drop(answer);

        assert!(resolve_captcha(request_id, Some("late-token".to_owned())).is_ok());
        assert!(resolve_captcha(request_id, Some("duplicate-token".to_owned())).is_ok());
        assert!(PENDING_CAPTCHAS.with(|pending| pending.finish(request_id)));
        assert!(!PENDING_CAPTCHAS.with(|pending| pending.finish(request_id)));
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn seed_bearing_setup_values_redact_the_seed_from_debug_output() {
        let values = [
            format!(
                "{:?}",
                WalletSetupStep::BackupSeed {
                    seed: SEED.to_owned(),
                    first_wallet_setup: true,
                }
            ),
            format!(
                "{:?}",
                WalletSetupResponse::Choice(WalletSetupChoice::ExistingSeed {
                    seed: SEED.split_whitespace().map(str::to_owned).collect()
                })
            ),
            format!(
                "{:?}",
                EngineEvent::SeedPhrase(SeedPhrase {
                    query_id: "seed-query".to_owned(),
                    seed: SEED.to_owned(),
                })
            ),
        ];

        for value in values {
            assert!(value.contains("[REDACTED]"));
            assert!(!value.contains(SEED));
        }
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn command_boundary_rejects_invalid_network_addresses() {
        let invalid_node = serde_json::json!({
            "cmd": "start_swap",
            "args": {
                "maker": ["/ip4/127.0.0.1/tcp/9939/ws"],
                "monero_nodes": ["not a URL"],
                "btc_sats": 1,
                "monero_receive_address": "address",
            },
        });
        let invalid_maker = serde_json::json!({
            "cmd": "subscribe_maker",
            "args": { "maker": ["not a multiaddr"] },
        });

        assert!(serde_json::from_value::<Command>(invalid_node).is_err());
        assert!(serde_json::from_value::<Command>(invalid_maker).is_err());
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn start_swap_context_serializes_only_what_it_holds() {
        assert_eq!(
            serde_json::to_value(SwapStartContext::default()).expect("serialize context"),
            serde_json::json!({})
        );
        assert_eq!(
            serde_json::to_value(SwapStartContext {
                website_origin: Some("https://site.example".to_owned()),
                bitcoin_refund_address: Some("tb1qexample".to_owned()),
            })
            .expect("serialize context"),
            serde_json::json!({
                "website_origin": "https://site.example",
                "bitcoin_refund_address": "tb1qexample",
            })
        );
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn start_swap_refund_address_is_optional() {
        let start_swap = |bitcoin_refund_address: Option<&str>| {
            let mut args = serde_json::json!({
                "maker": ["/ip4/127.0.0.1/tcp/9939/ws"],
                "monero_nodes": ["https://node.example:18081"],
                "btc_sats": 1,
                "monero_receive_address": "address",
            });
            if let Some(address) = bitcoin_refund_address {
                args["bitcoin_refund_address"] = serde_json::Value::String(address.to_owned());
            }
            let command = serde_json::json!({ "cmd": "start_swap", "args": args });
            let Command::StartSwap {
                bitcoin_refund_address,
                ..
            } = serde_json::from_value::<Command>(command).expect("start_swap should parse")
            else {
                panic!("start_swap parsed as another command");
            };
            bitcoin_refund_address
        };

        assert_eq!(start_swap(None), None);
        assert_eq!(start_swap(Some("")), Some(String::new()));
        assert_eq!(
            start_swap(Some("tb1qexample")),
            Some("tb1qexample".to_owned())
        );
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn setup_wallet_canonicalizes_and_validates_sync_server_urls() {
        let setup = |sync_servers: serde_json::Value| {
            serde_json::json!({
                "cmd": "setup_wallet",
                "args": {
                    "esplora_urls": ["https://esplora.example/api"],
                    "sync_servers": sync_servers,
                    "network": "testnet",
                    "monero_double_spend_safe_confirmations": 5,
                },
            })
        };
        let command = serde_json::from_value::<Command>(setup(serde_json::json!([
            " HTTPS://EXAMPLE.COM:443/base/// ",
            "http://backup.example:8080/root/",
        ])))
        .expect("valid sync server URLs should deserialize");
        let Command::SetupWallet { sync_servers, .. } = command else {
            panic!("the command should set up a wallet")
        };
        assert_eq!(
            sync_servers.into_urls(),
            [
                "https://example.com/base".to_owned(),
                "http://backup.example:8080/root".to_owned(),
            ]
        );
        assert!(serde_json::from_value::<Command>(setup(serde_json::json!([]))).is_ok());
        let Ok(Command::SetupWallet {
            remembered_wallet: None,
            ..
        }) = serde_json::from_value::<Command>(setup(serde_json::json!([])))
        else {
            panic!("setup without a remembered wallet should name none")
        };
        let mut reopen = setup(serde_json::json!([]));
        reopen["args"]["remembered_wallet"] = serde_json::json!("fingerprint");
        let Ok(Command::SetupWallet {
            remembered_wallet: Some(id),
            ..
        }) = serde_json::from_value::<Command>(reopen)
        else {
            panic!("a reopen should name its remembered wallet")
        };
        assert_eq!(id, "fingerprint");

        for invalid in [
            serde_json::json!(["ftp://example.com"]),
            serde_json::json!(["https://user@example.com"]),
            serde_json::json!(["https://:password@example.com"]),
            serde_json::json!(["https://@example.com"]),
            serde_json::json!(["https://example.com?tenant=one"]),
            serde_json::json!(["https://example.com#replica"]),
            serde_json::json!(["https://example.com", "https://EXAMPLE.COM/"]),
        ] {
            let description = invalid.to_string();
            assert!(
                serde_json::from_value::<Command>(setup(invalid)).is_err(),
                "accepted invalid sync server URLs: {description}"
            );
        }
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn cancellation_requires_a_swap_id_at_the_command_boundary() {
        let request = serde_json::from_value::<CommandRequest>(serde_json::json!({
            "request_id": "0ed86fc4-7ca7-4595-bbe7-e439641f5c8d",
            "command": {
                "cmd": "cancel_swap",
                "args": {
                    "swap_id": "6c03d324-9666-4747-b8da-5aaea21c6df7",
                    "disable_auto_resume": true
                },
            },
        }))
        .expect("an addressed cancellation should deserialize");
        let Command::CancelSwap {
            swap_id,
            disable_auto_resume,
        } = request.command
        else {
            panic!("the request should contain a cancellation");
        };

        assert_eq!(request.request_id, "0ed86fc4-7ca7-4595-bbe7-e439641f5c8d");
        assert_eq!(swap_id, "6c03d324-9666-4747-b8da-5aaea21c6df7");
        assert!(disable_auto_resume);
        assert!(serde_json::from_value::<CommandRequest>(serde_json::json!({
            "request_id": "0ed86fc4-7ca7-4595-bbe7-e439641f5c8d",
            "command": { "cmd": "cancel_swap", "args": {} },
        }))
        .is_err());
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn bitcoin_lock_estimate_has_a_correlated_money_safe_wire_shape() {
        let request = serde_json::from_value::<CommandRequest>(serde_json::json!({
            "request_id": "0ed86fc4-7ca7-4595-bbe7-e439641f5c8d",
            "command": {
                "cmd": "estimate_bitcoin_lock",
                "args": {
                    "query_id": "amount-1",
                    "purpose": "entered",
                    "input": {
                        "type": "Entered",
                        "content": { "entered_sats": 100_000_000 }
                    }
                }
            }
        }))
        .expect("a lock estimate request should deserialize");

        assert!(matches!(
            request.command,
            Command::EstimateBitcoinLock { .. }
        ));

        let event = EngineEvent::BitcoinLockAmountEstimate(BitcoinLockAmountEstimate {
            query_id: "amount-1".to_owned(),
            purpose: BitcoinLockEstimatePurpose::Entered,
            entered_sats: 100_000_000,
            lock_sats: 99_999_000,
            fee_sats: 1_000,
            apollo_fee_sats: None,
        });
        assert_eq!(
            serde_json::to_value(event).expect("the lock estimate should serialize"),
            serde_json::json!({
                "channelName": "BitcoinLockAmountEstimate",
                "event": {
                    "query_id": "amount-1",
                    "purpose": "entered",
                    "entered_sats": 100_000_000,
                    "lock_sats": 99_999_000,
                    "fee_sats": 1_000
                }
            })
        );

        let with_backup = EngineEvent::BitcoinLockAmountEstimate(BitcoinLockAmountEstimate {
            query_id: "amount-2".to_owned(),
            purpose: BitcoinLockEstimatePurpose::Entered,
            entered_sats: 100_000_000,
            lock_sats: 99_997_406,
            fee_sats: 2_594,
            apollo_fee_sats: Some(1_594),
        });
        assert_eq!(
            serde_json::to_value(with_backup).expect("the lock estimate should serialize")["event"]
                ["apollo_fee_sats"],
            serde_json::json!(1_594)
        );
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn released_progress_wire_distinguishes_retry_from_terminal_release() {
        let retry = swap_bob::progress::TauriSwapProgressEvent::retrying(43_000);
        let terminal = swap_bob::progress::TauriSwapProgressEvent::Released;

        assert_eq!(
            serde_json::to_value(retry).expect("serialize retry release"),
            serde_json::json!({
                "type": "Released",
                "content": { "next_auto_resume_at_unix_ms": 43_000 },
            })
        );
        assert_eq!(
            serde_json::to_value(terminal).expect("serialize terminal release"),
            serde_json::json!({
                "type": "Released",
                "content": { "next_auto_resume_at_unix_ms": null },
            })
        );
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn driver_snapshots_and_transitions_keep_their_identity_on_the_wire() {
        let snapshot = EngineEvent::SwapDrivers(vec![SwapDriverSnapshot {
            swap_id: "6c03d324-9666-4747-b8da-5aaea21c6df7".to_owned(),
            kind: SwapDriverKind::Start,
            flow_id: Some("b47ad1ea-d3d4-492e-8113-3329bc3bfa21".to_owned()),
            phase: SwapDriverPhase::Running,
        }]);
        let transition = EngineEvent::SwapDriverTransition(SwapDriverTransition {
            swap_id: "6c03d324-9666-4747-b8da-5aaea21c6df7".to_owned(),
            kind: SwapDriverKind::Start,
            flow_id: Some("b47ad1ea-d3d4-492e-8113-3329bc3bfa21".to_owned()),
            transition: SwapDriverTransitionKind::Stopping,
        });

        assert_eq!(
            serde_json::to_value(snapshot).expect("the snapshot should serialize"),
            serde_json::json!({
                "channelName": "SwapDrivers",
                "event": [{
                    "swap_id": "6c03d324-9666-4747-b8da-5aaea21c6df7",
                    "kind": "start",
                    "flow_id": "b47ad1ea-d3d4-492e-8113-3329bc3bfa21",
                    "phase": "running",
                }],
            }),
        );
        assert_eq!(
            serde_json::to_value(transition).expect("the transition should serialize"),
            serde_json::json!({
                "channelName": "SwapDriverTransition",
                "event": {
                    "swap_id": "6c03d324-9666-4747-b8da-5aaea21c6df7",
                    "kind": "start",
                    "flow_id": "b47ad1ea-d3d4-492e-8113-3329bc3bfa21",
                    "transition": { "type": "Stopping" },
                },
            }),
        );
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn a_start_flow_carries_its_driver_identity_on_the_wire() {
        let starting = EngineEvent::SwapStart(SwapStartRequest {
            flow_id: "b47ad1ea-d3d4-492e-8113-3329bc3bfa21".to_owned(),
            request_id: None,
            step: SwapStartStep::Starting {
                swap_id: "6c03d324-9666-4747-b8da-5aaea21c6df7".to_owned(),
            },
            answered: false,
        });

        assert_eq!(
            serde_json::to_value(starting).expect("the initial start flow should serialize"),
            serde_json::json!({
                "channelName": "SwapStart",
                "event": {
                    "flow_id": "b47ad1ea-d3d4-492e-8113-3329bc3bfa21",
                    "request_id": null,
                    "step": {
                        "type": "Starting",
                        "content": {
                            "swap_id": "6c03d324-9666-4747-b8da-5aaea21c6df7",
                        },
                    },
                    "answered": false,
                },
            }),
        );
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn task_lifecycle_and_error_chains_are_explicit_on_the_wire() {
        let failure = anyhow::anyhow!("storage unavailable")
            .context("Failed to open the wallet")
            .context("Wallet setup failed");
        let driver = |transition| {
            EngineEvent::SwapDriverTransition(SwapDriverTransition {
                swap_id: "6c03d324-9666-4747-b8da-5aaea21c6df7".to_owned(),
                kind: SwapDriverKind::Resume,
                flow_id: None,
                transition,
            })
        };
        let events = [
            driver(SwapDriverTransitionKind::Completed),
            driver(SwapDriverTransitionKind::Cancelled),
            driver(SwapDriverTransitionKind::Failed {
                error: error_chain(&failure),
            }),
            EngineEvent::WalletOperationStarted(WalletOperationStarted {
                operation: WalletOperationKind::Setup,
            }),
            EngineEvent::WalletOperationFinished(WalletOperationCompletion {
                operation: WalletOperationKind::Setup,
                outcome: WalletOperationOutcome::Completed,
            }),
            EngineEvent::WalletOperationFinished(WalletOperationCompletion {
                operation: WalletOperationKind::Sync,
                outcome: WalletOperationOutcome::Failed {
                    error: error_chain(&failure),
                },
            }),
        ];
        let values = events
            .into_iter()
            .map(|event| serde_json::to_value(event).expect("the terminal event should serialize"))
            .collect::<Vec<_>>();

        assert_eq!(
            values[0]["event"]["transition"],
            serde_json::json!({ "type": "Completed" })
        );
        assert_eq!(
            values[1]["event"]["transition"],
            serde_json::json!({ "type": "Cancelled" })
        );
        assert_eq!(
            values[2]["event"]["transition"],
            serde_json::json!({
                "type": "Failed",
                "content": {
                    "error": "Wallet setup failed: Failed to open the wallet: storage unavailable",
                },
            })
        );
        assert_eq!(
            values[3],
            serde_json::json!({
                "channelName": "WalletOperationStarted",
                "event": { "operation": "setup" },
            })
        );
        assert_eq!(
            values[4],
            serde_json::json!({
                "channelName": "WalletOperationFinished",
                "event": {
                    "operation": "setup",
                    "outcome": { "type": "Completed" },
                },
            })
        );
        assert_eq!(
            values[5]["event"]["outcome"],
            serde_json::json!({
                "type": "Failed",
                "content": {
                    "error": "Wallet setup failed: Failed to open the wallet: storage unavailable",
                },
            })
        );
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn acted_on_channel_values_have_wire_discriminants() {
        let command = EngineEvent::CommandDone {
            request_id: "0ed86fc4-7ca7-4595-bbe7-e439641f5c8d".to_owned(),
            command: CommandName::StartSwap,
            error: Some("The swap did not get going".to_owned()),
        };
        let chooser = WalletSetupStep::SeedDetails {
            route: WalletSetupRoute::Existing,
            error: Some(SeedChoiceError::InvalidSeedPhrase {
                message: "That is not a valid BIP39 seed phrase".to_owned(),
            }),
            wallets: Vec::new(),
        };

        assert_eq!(
            serde_json::to_value(command).expect("the command event should serialize"),
            serde_json::json!({
                "channelName": "CommandDone",
                "event": {
                    "request_id": "0ed86fc4-7ca7-4595-bbe7-e439641f5c8d",
                    "command": "start_swap",
                    "error": "The swap did not get going",
                },
            }),
        );
        assert_eq!(
            serde_json::to_value(chooser).expect("the chooser should serialize"),
            serde_json::json!({
                "type": "SeedDetails",
                "content": {
                    "route": "existing",
                    "error": {
                        "type": "InvalidSeedPhrase",
                        "content": {
                            "message": "That is not a valid BIP39 seed phrase",
                        },
                    },
                    "wallets": [],
                },
            }),
        );
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn storage_and_sync_decisions_have_stable_redacted_wire_shapes() {
        let resumable = EngineEvent::ResumableSwaps(vec![
            ResumableSwap::Ready(ReadyResumableSwap {
                swap_id: "6c03d324-9666-4747-b8da-5aaea21c6df7".to_owned(),
                btc_amount: 42,
                xmr_amount: 84,
                btc_lock_fee: 2,
                cancel_timelock: 20,
                punish_timelock: 40,
                state_name: "started".to_owned(),
                updated_at: "now".to_owned(),
                warnings: vec![StorageWarning {
                    key_class: StorageKeyClass::MakerPeer,
                    reason: StorageIssueReason::ConcurrentValues,
                }],
            }),
            ResumableSwap::Blocked(BlockedResumableSwap {
                swap_id: None,
                key_class: StorageKeyClass::DocumentKey,
                reason: StorageIssueReason::MalformedKey,
            }),
        ]);
        assert_eq!(
            serde_json::to_value(resumable).expect("the resumable event should serialize"),
            serde_json::json!({
                "channelName": "ResumableSwaps",
                "event": [
                    {
                        "type": "Ready",
                        "content": {
                            "swap_id": "6c03d324-9666-4747-b8da-5aaea21c6df7",
                            "btc_amount": 42,
                            "xmr_amount": 84,
                            "btc_lock_fee": 2,
                            "cancel_timelock": 20,
                            "punish_timelock": 40,
                            "state_name": "started",
                            "updated_at": "now",
                            "warnings": [{
                                "key_class": "maker_peer",
                                "reason": "concurrent_values",
                            }],
                        },
                    },
                    {
                        "type": "Blocked",
                        "content": {
                            "swap_id": null,
                            "key_class": "document_key",
                            "reason": "malformed_key",
                        },
                    },
                ],
            })
        );

        let past = EngineEvent::PastSwaps(PastSwapsPage {
            swaps: vec![PastSwap {
                swap_id: "6c03d324-9666-4747-b8da-5aaea21c6df7".to_owned(),
                btc_amount: 42,
                xmr_amount: 84,
                state_name: "xmr is redeemed".to_owned(),
                finished_at_micros: 1_786_207_822_978_000,
                transactions: vec![SwapTransaction {
                    kind: SwapTransactionKind::BitcoinLock,
                    txid: "ab".repeat(32),
                }],
            }],
            offset: 0,
            next_offset: Some(10),
        });
        assert_eq!(
            serde_json::to_value(past).expect("the past-swaps event should serialize"),
            serde_json::json!({
                "channelName": "PastSwaps",
                "event": {
                    "swaps": [{
                        "swap_id": "6c03d324-9666-4747-b8da-5aaea21c6df7",
                        "btc_amount": 42,
                        "xmr_amount": 84,
                        "state_name": "xmr is redeemed",
                        "finished_at_micros": 1_786_207_822_978_000_i64,
                        "transactions": [{
                            "kind": "BitcoinLock",
                            "txid": "ab".repeat(32),
                        }],
                    }],
                    "offset": 0,
                    "next_offset": 10,
                },
            })
        );

        let transactions = EngineEvent::WalletTransactions(vec![
            WalletTransaction {
                txid: "cd".repeat(32),
                received_sats: 0,
                sent_sats: 1_000,
                fee_sats: Some(200),
                confirmation: WalletTransactionConfirmation::Confirmed {
                    height: 7,
                    time: 1_786_207_822,
                },
                address: None,
                swap: Some(WalletTransactionSwap {
                    swap_id: "6c03d324-9666-4747-b8da-5aaea21c6df7".to_owned(),
                    kind: SwapTransactionKind::BitcoinLock,
                    btc_amount: 800,
                    xmr_amount: 84,
                    state_name: "btc is locked".to_owned(),
                    finished_at_micros: None,
                    transactions: Vec::new(),
                }),
            },
            WalletTransaction {
                txid: "ef".repeat(32),
                received_sats: 5_000,
                sent_sats: 0,
                fee_sats: None,
                confirmation: WalletTransactionConfirmation::Unconfirmed { last_seen: None },
                address: Some("tb1qexample".to_owned()),
                swap: None,
            },
        ]);
        assert_eq!(
            serde_json::to_value(transactions).expect("the wallet transactions should serialize"),
            serde_json::json!({
                "channelName": "WalletTransactions",
                "event": [
                    {
                        "txid": "cd".repeat(32),
                        "received_sats": 0,
                        "sent_sats": 1_000,
                        "fee_sats": 200,
                        "confirmation": {
                            "type": "Confirmed",
                            "content": { "height": 7, "time": 1_786_207_822 },
                        },
                        "swap": {
                            "swap_id": "6c03d324-9666-4747-b8da-5aaea21c6df7",
                            "kind": "BitcoinLock",
                            "btc_amount": 800,
                            "xmr_amount": 84,
                            "state_name": "btc is locked",
                            "transactions": [],
                        },
                    },
                    {
                        "txid": "ef".repeat(32),
                        "received_sats": 5_000,
                        "sent_sats": 0,
                        "confirmation": { "type": "Unconfirmed", "content": {} },
                        "address": "tb1qexample",
                    },
                ],
            })
        );

        let summary = EngineEvent::SyncSummary(SyncSummary::Configured(ConfiguredSyncSummary {
            servers: vec![
                SyncServerSummary {
                    whitelist_pending: false,
                    quota_exceeded: false,
                    server_id: "server-unavailable".to_owned(),
                    url: "https://unavailable.example".to_owned(),
                    health: SyncServerHealth::Unavailable {
                        failure: SyncServerFailure {
                            reason: SyncServerFailureReason::Timeout,
                            message: "request timed out".to_owned(),
                        },
                        retry_attempt: 2,
                        retry_in_ms: 1_500,
                        last_confirmation: SyncLastConfirmation::At { confirmed_at_ms: 5 },
                    },
                    startup: SyncStartupTargetState::Unconfirmed,
                },
                SyncServerSummary {
                    whitelist_pending: false,
                    quota_exceeded: false,
                    server_id: "server-untrusted".to_owned(),
                    url: "https://untrusted.example".to_owned(),
                    health: SyncServerHealth::Untrusted {
                        failure: SyncServerFailure {
                            reason: SyncServerFailureReason::Integrity,
                            message: "body hash did not match".to_owned(),
                        },
                        last_confirmation: SyncLastConfirmation::Never,
                    },
                    startup: SyncStartupTargetState::Unconfirmed,
                },
            ],
            startup: SyncStartupCoverage {
                confirmed_targets: 0,
                configured_targets: 2,
                missing_targets: 0,
                unconfirmed_targets: 2,
            },
            rows: vec![
                SyncChangeset {
                    blob_id: "all-confirmed".to_owned(),
                    created_at_ms: 7,
                    encrypted_size_bytes: 42,
                    local: SyncLocalState::Applied {
                        authored_here: true,
                        received_remotely: false,
                    },
                    replicas: SyncReplicaCoverage {
                        confirmed_targets: 2,
                        configured_targets: 2,
                        missing_targets: 0,
                        uploading_targets: 0,
                        unconfirmed_targets: 0,
                    },
                    servers: vec![SyncReplicaTarget {
                        server_id: "server-a".to_owned(),
                        state: SyncReplicaState::Present {
                            server_created_at_ms: 6,
                            confirmed_at_ms: 8,
                        },
                    }],
                },
                SyncChangeset {
                    blob_id: "one-missing".to_owned(),
                    created_at_ms: 8,
                    encrypted_size_bytes: 43,
                    local: SyncLocalState::Applied {
                        authored_here: true,
                        received_remotely: false,
                    },
                    replicas: SyncReplicaCoverage {
                        confirmed_targets: 1,
                        configured_targets: 2,
                        missing_targets: 1,
                        uploading_targets: 0,
                        unconfirmed_targets: 0,
                    },
                    servers: vec![SyncReplicaTarget {
                        server_id: "server-b".to_owned(),
                        state: SyncReplicaState::Missing,
                    }],
                },
                SyncChangeset {
                    blob_id: "one-uploading".to_owned(),
                    created_at_ms: 9,
                    encrypted_size_bytes: 44,
                    local: SyncLocalState::Applied {
                        authored_here: true,
                        received_remotely: false,
                    },
                    replicas: SyncReplicaCoverage {
                        confirmed_targets: 1,
                        configured_targets: 2,
                        missing_targets: 0,
                        uploading_targets: 1,
                        unconfirmed_targets: 0,
                    },
                    servers: vec![SyncReplicaTarget {
                        server_id: "server-b".to_owned(),
                        state: SyncReplicaState::Uploading,
                    }],
                },
                SyncChangeset {
                    blob_id: "one-unavailable".to_owned(),
                    created_at_ms: 10,
                    encrypted_size_bytes: 45,
                    local: SyncLocalState::Applied {
                        authored_here: true,
                        received_remotely: false,
                    },
                    replicas: SyncReplicaCoverage {
                        confirmed_targets: 1,
                        configured_targets: 2,
                        missing_targets: 0,
                        uploading_targets: 0,
                        unconfirmed_targets: 1,
                    },
                    servers: vec![SyncReplicaTarget {
                        server_id: "server-unavailable".to_owned(),
                        state: SyncReplicaState::Unavailable,
                    }],
                },
                SyncChangeset {
                    blob_id: "one-untrusted".to_owned(),
                    created_at_ms: 11,
                    encrypted_size_bytes: 46,
                    local: SyncLocalState::Applied {
                        authored_here: true,
                        received_remotely: false,
                    },
                    replicas: SyncReplicaCoverage {
                        confirmed_targets: 1,
                        configured_targets: 2,
                        missing_targets: 0,
                        uploading_targets: 0,
                        unconfirmed_targets: 1,
                    },
                    servers: vec![SyncReplicaTarget {
                        server_id: "server-untrusted".to_owned(),
                        state: SyncReplicaState::Untrusted,
                    }],
                },
                SyncChangeset {
                    blob_id: "remote-only".to_owned(),
                    created_at_ms: 12,
                    encrypted_size_bytes: 47,
                    local: SyncLocalState::Missing { source_count: 2 },
                    replicas: SyncReplicaCoverage {
                        confirmed_targets: 2,
                        configured_targets: 2,
                        missing_targets: 0,
                        uploading_targets: 0,
                        unconfirmed_targets: 0,
                    },
                    servers: vec![],
                },
                SyncChangeset {
                    blob_id: "downloaded-awaiting-replication".to_owned(),
                    created_at_ms: 13,
                    encrypted_size_bytes: 48,
                    local: SyncLocalState::Applied {
                        authored_here: false,
                        received_remotely: true,
                    },
                    replicas: SyncReplicaCoverage {
                        confirmed_targets: 1,
                        configured_targets: 2,
                        missing_targets: 1,
                        uploading_targets: 0,
                        unconfirmed_targets: 0,
                    },
                    servers: vec![],
                },
            ],
        }));
        let summary = serde_json::to_value(summary).expect("the sync summary should serialize");
        assert_eq!(summary["channelName"], "SyncSummary");
        assert_eq!(summary["event"]["type"], "Configured");
        assert_eq!(
            summary["event"]["content"]["startup"],
            serde_json::json!({
                "confirmed_targets": 0,
                "configured_targets": 2,
                "missing_targets": 0,
                "unconfirmed_targets": 2,
            })
        );
        let rows = &summary["event"]["content"]["rows"];
        assert_eq!(rows[0]["replicas"]["confirmed_targets"], 2);
        assert_eq!(rows[1]["servers"][0]["state"]["type"], "Missing");
        assert_eq!(rows[2]["servers"][0]["state"]["type"], "Uploading");
        assert_eq!(rows[3]["servers"][0]["state"]["type"], "Unavailable");
        assert_eq!(rows[4]["servers"][0]["state"]["type"], "Untrusted");
        assert_eq!(rows[5]["local"]["content"]["source_count"], 2);
        assert_eq!(rows[6]["local"]["content"]["received_remotely"], true);
        assert_eq!(rows[6]["replicas"]["missing_targets"], 1);
        assert_eq!(
            summary["event"]["content"]["servers"][0]["health"]["content"]["failure"]["reason"]
                ["type"],
            "Timeout"
        );
        assert_eq!(
            summary["event"]["content"]["servers"][1]["health"]["content"]["failure"]["reason"]
                ["type"],
            "Integrity"
        );

        let failure = EngineEvent::SyncSummary(SyncSummary::Failed {
            error: "Could not upload wallet changes: offline".to_owned(),
        });
        assert_eq!(
            serde_json::to_value(failure).expect("the sync failure should serialize"),
            serde_json::json!({
                "channelName": "SyncSummary",
                "event": {
                    "type": "Failed",
                    "content": {
                        "error": "Could not upload wallet changes: offline",
                    },
                },
            })
        );

        assert_eq!(
            serde_json::to_value(EngineEvent::SyncSummary(SyncSummary::Checking))
                .expect("the initial sync state should serialize"),
            serde_json::json!({
                "channelName": "SyncSummary",
                "event": { "type": "Checking" },
            })
        );
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn maker_network_events_keep_the_peer_id_on_the_wire() {
        let connection = EngineEvent::PeerConnection {
            peer_id: "maker-peer".to_owned(),
            change: swap_p2p::observe::ConnectionChange::Connection(
                swap_p2p::observe::ConnectionStatus::Connected,
            ),
        };
        let quote = EngineEvent::MakerQuote {
            peer_id: "maker-peer".to_owned(),
            quote: swap_p2p::protocols::quote::BidQuote::ZERO,
        };
        let redial = EngineEvent::PeerRedialScheduled {
            peer_id: "maker-peer".to_owned(),
            next_dial_in_ms: 4_000.0,
        };

        assert_eq!(
            serde_json::to_value(connection).expect("the connection event should serialize"),
            serde_json::json!({
                "channelName": "PeerConnection",
                "event": {
                    "peer_id": "maker-peer",
                    "change": {
                        "type": "Connection",
                        "content": "Connected",
                    },
                },
            }),
        );
        assert_eq!(
            serde_json::to_value(quote).expect("the quote event should serialize")["event"]
                ["peer_id"],
            "maker-peer",
        );
        assert_eq!(
            serde_json::to_value(redial).expect("the redial event should serialize"),
            serde_json::json!({
                "channelName": "PeerRedialScheduled",
                "event": {
                    "peer_id": "maker-peer",
                    "next_dial_in_ms": 4_000.0,
                },
            }),
        );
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

#[derive(Clone, Copy)]
pub struct WorkerEmitter;

impl WorkerEmitter {
    pub(crate) fn try_emit(event: &EngineEvent) -> Result<()> {
        let json = serde_json::to_string(event).context("Could not serialize an engine event")?;
        let scope = js_sys::global()
            .dyn_into::<DedicatedWorkerGlobalScope>()
            .map_err(|_| anyhow!("The engine is not running in a dedicated Worker"))?;
        scope
            .post_message(&JsValue::from_str(&json))
            .map_err(|error| anyhow!("Could not post an engine event to the page: {error:?}"))
    }
}

impl Emitter for WorkerEmitter {
    fn emit(&self, event: EngineEvent) {
        if let Err(error) = Self::try_emit(&event) {
            web_sys::console::error_1(&JsValue::from_str(&format!(
                "Could not emit an engine event: {error:#}"
            )));
        }
    }
}

struct Pending<T>(RefCell<HashMap<String, oneshot::Sender<T>>>);

struct PendingCaptcha {
    response: Option<oneshot::Sender<Option<String>>>,
}

struct PendingCaptchas(RefCell<HashMap<String, PendingCaptcha>>);

impl<T> Pending<T> {
    fn new() -> Self {
        Self(RefCell::new(HashMap::new()))
    }

    fn park(&self, request_id: String) -> oneshot::Receiver<T> {
        let (responder, answer) = oneshot::channel();
        self.0.borrow_mut().insert(request_id, responder);

        answer
    }

    fn take(&self, request_id: &str) -> Option<oneshot::Sender<T>> {
        self.0.borrow_mut().remove(request_id)
    }
}

impl PendingCaptchas {
    fn new() -> Self {
        Self(RefCell::new(HashMap::new()))
    }

    fn park(&self, request_id: String) -> oneshot::Receiver<Option<String>> {
        let (response, answer) = oneshot::channel();
        self.0.borrow_mut().insert(
            request_id,
            PendingCaptcha {
                response: Some(response),
            },
        );
        answer
    }

    fn response(&self, request_id: &str) -> Option<oneshot::Sender<Option<String>>> {
        self.0.borrow_mut().get_mut(request_id)?.response.take()
    }

    fn finish(&self, request_id: &str) -> bool {
        self.0.borrow_mut().remove(request_id).is_some()
    }
}

thread_local! {
    static PENDING_APPROVALS: Pending<bool> = Pending::new();
    static PENDING_SETUP: Pending<WalletSetupResponse> = Pending::new();
    static PENDING_SWAP_START: Pending<SwapStartResponse> = Pending::new();
    static PENDING_CAPTCHAS: PendingCaptchas = PendingCaptchas::new();
    static PEER_CONNECTIONS: RefCell<HashMap<libp2p::PeerId, tokio::sync::watch::Sender<bool>>> = RefCell::new(HashMap::new());
}

pub(crate) fn peer_connection_receiver(
    peer_id: libp2p::PeerId,
) -> tokio::sync::watch::Receiver<bool> {
    PEER_CONNECTIONS.with(|connections| {
        connections
            .borrow_mut()
            .entry(peer_id)
            .or_insert_with(|| tokio::sync::watch::channel(false).0)
            .subscribe()
    })
}

pub(crate) fn clear_peer_connections() {
    PEER_CONNECTIONS.with(|connections| connections.borrow_mut().clear());
}

pub(crate) fn resolve_captcha(request_id: &str, token: Option<String>) -> Result<()> {
    if let Some(token) = token.as_ref() {
        ensure!(!token.trim().is_empty(), "The CAPTCHA token is empty");
        ensure!(token.len() <= 8 * 1024, "The CAPTCHA token is too large");
    }
    let Some(responder) = PENDING_CAPTCHAS.with(|pending| pending.response(request_id)) else {
        return Ok(());
    };
    let _ = responder.send(token);
    Ok(())
}

pub(crate) async fn await_captcha_response<E: Emitter>(
    emitter: &E,
    request_id: &str,
    site_key: &str,
    timeout_secs: u64,
    required: bool,
) -> Result<Option<String>> {
    ensure!(!site_key.is_empty(), "The CAPTCHA site key is empty");
    ensure!(site_key.len() <= 128, "The CAPTCHA site key is too large");
    ensure!(
        site_key
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || character == '-'),
        "The CAPTCHA site key is invalid"
    );
    if !(1..=crate::transport::MAX_CAPTCHA_TIMEOUT_SECS).contains(&timeout_secs) {
        bail!("The CAPTCHA timeout is outside the supported range");
    }

    let answer = PENDING_CAPTCHAS.with(|pending| pending.park(request_id.to_owned()));
    emitter.emit(EngineEvent::CaptchaChallenge(CaptchaChallenge {
        request_id: request_id.to_owned(),
        site_key: site_key.to_owned(),
        timeout_secs,
        required,
    }));

    let response = swap_p2p::timer::timeout(Duration::from_secs(timeout_secs), answer).await;
    response
        .context("The CAPTCHA challenge timed out")?
        .context("The CAPTCHA challenge was dropped")
}

pub(crate) fn finish_captcha<E: Emitter>(
    emitter: &E,
    request_id: &str,
    resolution: CaptchaResolution,
) {
    if !PENDING_CAPTCHAS.with(|pending| pending.finish(request_id)) {
        return;
    }

    emitter.emit(EngineEvent::CaptchaFinished(CaptchaFinished {
        request_id: request_id.to_owned(),
        resolution,
    }));
}

pub(crate) fn resolve_approval(request_id: &str, accept: bool) -> Result<()> {
    let responder = PENDING_APPROVALS
        .with(|pending| pending.take(request_id))
        .with_context(|| format!("No approval is pending under {request_id}"))?;

    responder
        .send(accept)
        .map_err(|_| anyhow!("The engine had already stopped waiting for approval {request_id}"))
}

pub(crate) fn resolve_setup(request_id: &str, response: WalletSetupResponse) -> Result<()> {
    let responder = PENDING_SETUP
        .with(|pending| pending.take(request_id))
        .with_context(|| format!("No wallet-setup step is pending under {request_id}"))?;

    responder
        .send(response)
        .map_err(|_| anyhow!("The engine had already stopped waiting for setup step {request_id}"))
}

pub(crate) fn resolve_swap_start(request_id: &str, response: SwapStartResponse) -> Result<()> {
    let responder = PENDING_SWAP_START
        .with(|pending| pending.take(request_id))
        .with_context(|| format!("No swap-start step is pending under {request_id}"))?;

    responder.send(response).map_err(|_| {
        anyhow!("The engine had already stopped waiting for swap-start step {request_id}")
    })
}

pub(crate) fn emit_swap_start_step<E: Emitter>(emitter: &E, flow_id: &str, step: SwapStartStep) {
    emitter.emit(EngineEvent::SwapStart(SwapStartRequest {
        flow_id: flow_id.to_owned(),
        request_id: None,
        step,
        answered: false,
    }));
}

pub(crate) async fn await_swap_start_approval<E: Emitter>(
    emitter: &E,
    flow_id: &str,
    details: LockBitcoinDetails,
    context: SwapStartContext,
    timeout_secs: u64,
) -> Result<bool> {
    let request_id = Uuid::new_v4().to_string();
    let expiration_ts = crate::wallet::now_secs() + timeout_secs;
    let step = SwapStartStep::Approve {
        details: details.clone(),
        context: context.clone(),
        expiration_ts,
        answer: None,
    };
    let answer = PENDING_SWAP_START.with(|pending| pending.park(request_id.clone()));

    emitter.emit(EngineEvent::SwapStart(SwapStartRequest {
        flow_id: flow_id.to_owned(),
        request_id: Some(request_id.clone()),
        step: step.clone(),
        answered: false,
    }));

    let response = match swap_p2p::timer::timeout(Duration::from_secs(timeout_secs), answer).await {
        Ok(Ok(response)) => response,
        Ok(Err(_dropped)) => SwapStartResponse::Approval(false),
        Err(_elapsed) => SwapStartResponse::Approval(false),
    };

    PENDING_SWAP_START.with(|pending| pending.take(&request_id));

    let SwapStartResponse::Approval(accept) = response;

    emitter.emit(EngineEvent::SwapStart(SwapStartRequest {
        flow_id: flow_id.to_owned(),
        request_id: Some(request_id),
        step: SwapStartStep::Approve {
            details,
            context,
            expiration_ts,
            answer: Some(accept),
        },
        answered: true,
    }));

    Ok(accept)
}

pub(crate) async fn await_setup_response<E: Emitter>(
    emitter: &E,
    step: WalletSetupStep,
) -> Result<WalletSetupResponse> {
    let request_id = Uuid::new_v4().to_string();
    let answer = PENDING_SETUP.with(|pending| pending.park(request_id.clone()));

    tracing::info!(target: "moksha_engine", %request_id, ?step, "Waiting for the user to answer a wallet-setup step");

    emitter.emit(EngineEvent::WalletSetup(WalletSetupRequest {
        request_id: request_id.clone(),
        step: step.clone(),
        answered: false,
    }));

    let response = answer.await.map_err(|_dropped| {
        PENDING_SETUP.with(|pending| pending.take(&request_id));

        anyhow!("The wallet-setup step {request_id} was dropped without an answer")
    })?;

    tracing::info!(target: "moksha_engine", %request_id, ?response, "The user answered a wallet-setup step");

    emitter.emit(EngineEvent::WalletSetup(WalletSetupRequest {
        request_id,
        step,
        answered: true,
    }));

    Ok(response)
}

pub(crate) async fn await_bitcoin_approval<E: Emitter>(
    emitter: &E,
    details: LockBitcoinDetails,
    timeout_secs: u64,
) -> Result<bool> {
    let request_id = Uuid::new_v4().to_string();
    let expiration_ts = crate::wallet::now_secs() + timeout_secs;
    let answer = PENDING_APPROVALS.with(|pending| pending.park(request_id.clone()));

    tracing::info!(
        target: "moksha_engine",
        %request_id,
        btc_lock_amount = %details.btc_lock_amount,
        btc_network_fee = %details.btc_network_fee,
        xmr_receive_amount = %details.xmr_receive_amount,
        btc_amnesty_amount = %details.btc_amnesty_amount,
        has_full_refund_signature = details.has_full_refund_signature,
        "Waiting for the user to approve the Bitcoin lock; the amnesty amount is only refundable \
         with the maker's cooperation",
    );

    emitter.emit(EngineEvent::LockBitcoinApproval(LockBitcoinApproval {
        request_id: request_id.clone(),
        details: details.clone(),
        expiration_ts,
        answer: None,
    }));

    let accept = match swap_p2p::timer::timeout(Duration::from_secs(timeout_secs), answer).await {
        Ok(Ok(accept)) => accept,
        Ok(Err(_dropped)) => {
            tracing::warn!(target: "moksha_engine", %request_id, "The approval request was dropped without an answer; denying");
            false
        }
        Err(_elapsed) => {
            tracing::warn!(target: "moksha_engine", %request_id, timeout_secs, "Nobody approved the Bitcoin lock in time; denying");
            false
        }
    };

    PENDING_APPROVALS.with(|pending| pending.take(&request_id));

    tracing::info!(target: "moksha_engine", %request_id, accept, "Resolved the Bitcoin lock approval");

    emitter.emit(EngineEvent::LockBitcoinApproval(LockBitcoinApproval {
        request_id,
        details,
        expiration_ts,
        answer: Some(accept),
    }));

    Ok(accept)
}

pub(crate) fn emit_peer_connection_change<E: Emitter>(
    emitter: &E,
    peer_id: libp2p::PeerId,
    change: swap_p2p::observe::ConnectionChange,
) {
    tracing::info!(target: "moksha_engine", %peer_id, ?change, "Peer connection changed");
    if let swap_p2p::observe::ConnectionChange::Connection(status) = &change {
        let connected = *status == swap_p2p::observe::ConnectionStatus::Connected;
        PEER_CONNECTIONS.with(|connections| {
            connections
                .borrow_mut()
                .entry(peer_id)
                .or_insert_with(|| tokio::sync::watch::channel(false).0)
                .send_if_modified(|current| {
                    if *current == connected {
                        return false;
                    }
                    *current = connected;
                    true
                });
        });
    }
    emitter.emit(EngineEvent::PeerConnection {
        peer_id: peer_id.to_string(),
        change,
    });
}

pub(crate) fn emit_quotes_progress<E: Emitter>(
    emitter: &E,
    peers: Vec<(
        libp2p::PeerId,
        swap_p2p::protocols::quotes_cached::QuoteStatus,
    )>,
) {
    emitter.emit(EngineEvent::QuotesProgress {
        peers: peers
            .into_iter()
            .map(|(peer_id, quote_status)| EnginePeerQuoteProgress {
                peer_id: peer_id.to_string(),
                quote_status,
            })
            .collect(),
    });
}

impl swap_bob::EventLoopEmitter for WorkerEmitter {
    fn emit_peer_connection_change(
        &self,
        peer_id: libp2p::PeerId,
        change: swap_p2p::observe::ConnectionChange,
    ) {
        emit_peer_connection_change(self, peer_id, change);
    }

    fn emit_redial_scheduled(&self, peer_id: libp2p::PeerId, next_dial_in: Duration) {
        self.emit(EngineEvent::PeerRedialScheduled {
            peer_id: peer_id.to_string(),
            next_dial_in_ms: next_dial_in.as_secs_f64() * 1_000.0,
        });
    }

    fn emit_quotes_progress(
        &self,
        peers: Vec<(
            libp2p::PeerId,
            swap_p2p::protocols::quotes_cached::QuoteStatus,
        )>,
    ) {
        emit_quotes_progress(self, peers);
    }
}

#[async_trait::async_trait]
impl SwapProgressEmitter for WorkerEmitter {
    fn emit_swap_progress_event(&self, swap_id: Uuid, event: TauriSwapProgressEvent) {
        self.emit(EngineEvent::SwapProgress(TauriSwapProgressEventWrapper {
            swap_id,
            event,
        }));
    }

    async fn request_bitcoin_approval(
        &self,
        details: LockBitcoinDetails,
        timeout_secs: u64,
    ) -> Result<bool> {
        await_bitcoin_approval(self, details, timeout_secs).await
    }
}
