use crate::bitcoin::BitcoinLockAmountEstimate;
use crate::captcha::{CaptchaChallenge, CaptchaFinished};
#[cfg(doc)]
use crate::command::Command;
use crate::command::CommandName;
use crate::endpoint::MakerMultiaddr;
use crate::storage::StorageDiagnostics;
use crate::swap_driver::{SwapDriverSnapshot, SwapDriverTransition};
use crate::swap_record::{PastSwapsPage, ResumableSwap};
use crate::swap_start::{
    LockBitcoinApproval, SwapSetupErrorKind, SwapStartProgress, SwapStartRequest,
};
use crate::sync::SyncSummary;
use crate::wallet::{
    BitcoinWalletStatus, SeedPhrase, SupportAuthorization, WalletBackupExport,
    WalletOperationCompletion, WalletOperationStarted, WalletReady, WalletTransaction,
};
use crate::wallet_setup::WalletSetupRequest;
use crate::withdraw::BitcoinWithdrawRequest;
use serde::Serialize;
use swap_bob::logging::TauriLogEvent;
use swap_bob::progress::TauriSwapProgressEventWrapper;
use swap_p2p::protocols::quote::BidQuote;
use typeshare::typeshare;
use uuid::Uuid;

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
    SwapStartProgress {
        swap_id: String,
        progress: SwapStartProgress,
    },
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
    BitcoinWithdraw(BitcoinWithdrawRequest),
    MemoryUsage(MemoryUsage),
    SyncSummary(SyncSummary),
    SeedPhrase(SeedPhrase),
    WalletBackup(WalletBackupExport),
    SupportAuthorization(SupportAuthorization),
    ApolloStatus(swap_bob::apollo::ApolloStatus),
    StorageDiagnostics(StorageDiagnostics),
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

pub trait Emitter {
    fn emit(&self, event: EngineEvent);
}
