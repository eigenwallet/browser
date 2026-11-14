use crate::seeds::RememberedWallet;
use crate::setup_error::SwapSetupErrorKind;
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
            BitcoinNetwork::Testnet if cfg!(feature = "regtest") => Self::Regtest,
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

impl CommandFailure {
    pub(crate) fn new(error: &anyhow::Error) -> Self {
        Self {
            message: error_chain(error),
            kind: crate::setup_error::stop_reason(error),
        }
    }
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
mod channel_tests;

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
        .map_err(|_| StartStepError::CaptchaTimedOut)?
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

#[derive(Debug, thiserror::Error)]
pub(crate) enum StartStepError {
    #[error("The CAPTCHA challenge timed out")]
    CaptchaTimedOut,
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
    let swap_id = details.swap_id;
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

    let response = swap_p2p::timer::timeout(Duration::from_secs(timeout_secs), answer).await;

    PENDING_SWAP_START.with(|pending| pending.take(&request_id));

    let accept = matches!(response, Ok(Ok(SwapStartResponse::Approval(true))));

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

    match response {
        Ok(Ok(_)) => {
            if !accept {
                crate::setup_error::record_stop_before_lock(swap_id, None);
            }
            Ok(accept)
        }
        Ok(Err(_dropped)) => bail!("The swap-start approval was dropped without an answer"),
        Err(_elapsed) => {
            crate::setup_error::record_stop_before_lock(
                swap_id,
                Some(crate::setup_error::SwapSetupErrorKind::OfferExpired),
            );
            Ok(false)
        }
    }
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
    let swap_id = details.swap_id;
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

    let response = swap_p2p::timer::timeout(Duration::from_secs(timeout_secs), answer).await;

    PENDING_APPROVALS.with(|pending| pending.take(&request_id));

    let accept = matches!(response, Ok(Ok(true)));
    tracing::info!(target: "moksha_engine", %request_id, accept, "Resolved the Bitcoin lock approval");

    emitter.emit(EngineEvent::LockBitcoinApproval(LockBitcoinApproval {
        request_id,
        details,
        expiration_ts,
        answer: Some(accept),
    }));

    match response {
        Ok(Ok(accept)) => {
            if !accept {
                crate::setup_error::record_stop_before_lock(swap_id, None);
            }
            Ok(accept)
        }
        Ok(Err(_dropped)) => bail!("The approval request was dropped without an answer"),
        Err(_elapsed) => {
            crate::setup_error::record_stop_before_lock(
                swap_id,
                Some(crate::setup_error::SwapSetupErrorKind::OfferExpired),
            );
            Ok(false)
        }
    }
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
