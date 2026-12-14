use crate::bitcoin::{BitcoinLockAmountInput, BitcoinLockEstimatePurpose, BitcoinNetwork};
use crate::endpoint::{MakerMultiaddr, MoneroNodeUrl, SyncServerUrls};
#[cfg(doc)]
use crate::event::EngineEvent;
use crate::swap_start::SwapStartResponse;
use crate::wallet_setup::WalletSetupResponse;
#[cfg(doc)]
use crate::wallet_setup::{RememberedWallet, WalletSetupRequest, WalletSetupStep};
use serde::{Deserialize, Serialize};
use typeshare::typeshare;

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
    WithdrawBitcoin {
        flow_id: String,
        address: String,
        #[serde(default)]
        #[typeshare(serialized_as = "Option<number>")]
        amount_sats: Option<u64>,
    },
    ResolveWithdraw {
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
        fingerprint: String,
    },
    GetSetupSeed {
        query_id: String,
        request_id: String,
    },
    SupportAuthorization {
        query_id: String,
        peer_id: String,
    },
    ExportWalletBackup {
        query_id: String,
        network: BitcoinNetwork,
        fingerprint: String,
    },
    ApolloStatus,
    StorageDiagnostics,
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
    WithdrawBitcoin,
    ResolveWithdraw,
    CancelSwap,
    MemoryUsage,
    SyncSummary,
    GetSeedPhrase,
    GetSetupSeed,
    SupportAuthorization,
    ExportWalletBackup,
    ApolloStatus,
    StorageDiagnostics,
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
            Self::WithdrawBitcoin { .. } => CommandName::WithdrawBitcoin,
            Self::ResolveWithdraw { .. } => CommandName::ResolveWithdraw,
            Self::CancelSwap { .. } => CommandName::CancelSwap,
            Self::MemoryUsage => CommandName::MemoryUsage,
            Self::SyncSummary => CommandName::SyncSummary,
            Self::GetSeedPhrase { .. } => CommandName::GetSeedPhrase,
            Self::GetSetupSeed { .. } => CommandName::GetSetupSeed,
            Self::SupportAuthorization { .. } => CommandName::SupportAuthorization,
            Self::ExportWalletBackup { .. } => CommandName::ExportWalletBackup,
            Self::ApolloStatus => CommandName::ApolloStatus,
            Self::StorageDiagnostics => CommandName::StorageDiagnostics,
        }
    }

    pub fn swap_id(&self) -> Option<&str> {
        match self {
            Self::ResumeSwap { swap_id, .. } | Self::CancelSwap { swap_id, .. } => Some(swap_id),
            Self::StartSwap { .. }
            | Self::SetupWallet { .. }
            | Self::ResolveSetup { .. }
            | Self::ResolveCaptcha { .. }
            | Self::SyncWallet
            | Self::FullScanWallet
            | Self::ValidateMoneroAddress { .. }
            | Self::ValidateBitcoinAddress { .. }
            | Self::EstimateBitcoinLock { .. }
            | Self::SubscribeMaker { .. }
            | Self::SolveCaptcha { .. }
            | Self::ResolveSwapStart { .. }
            | Self::ListResumableSwaps
            | Self::ListPastSwaps { .. }
            | Self::ListWalletTransactions
            | Self::ResumeAllSwaps { .. }
            | Self::ListSwapDrivers
            | Self::ResolveApproval { .. }
            | Self::WithdrawBitcoin { .. }
            | Self::ResolveWithdraw { .. }
            | Self::MemoryUsage
            | Self::SyncSummary
            | Self::GetSeedPhrase { .. }
            | Self::GetSetupSeed { .. }
            | Self::SupportAuthorization { .. }
            | Self::ExportWalletBackup { .. }
            | Self::ApolloStatus
            | Self::StorageDiagnostics => None,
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
            Self::WithdrawBitcoin => "withdraw_bitcoin",
            Self::ResolveWithdraw => "resolve_withdraw",
            Self::CancelSwap => "cancel_swap",
            Self::MemoryUsage => "memory_usage",
            Self::SyncSummary => "sync_summary",
            Self::GetSeedPhrase => "get_seed_phrase",
            Self::GetSetupSeed => "get_setup_seed",
            Self::SupportAuthorization => "support_authorization",
            Self::ExportWalletBackup => "export_wallet_backup",
            Self::ApolloStatus => "apollo_status",
            Self::StorageDiagnostics => "storage_diagnostics",
        };

        formatter.write_str(name)
    }
}

#[cfg(test)]
mod tests;
