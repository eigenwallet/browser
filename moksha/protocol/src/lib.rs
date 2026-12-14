#[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
compile_error!("moksha-protocol only supports wasm32-unknown-unknown");

use getrandom as _;

#[cfg(doc)]
use swap_bob::logging::TauriLogEvent;
#[cfg(doc)]
use swap_bob::progress::TauriSwapProgressEventWrapper;

mod bitcoin;
mod captcha;
mod command;
mod endpoint;
mod event;
mod storage;
mod swap_driver;
mod swap_record;
mod swap_start;
mod sync;
mod wallet;
mod wallet_setup;
mod withdraw;

pub use bitcoin::{
    BitcoinLockAmountEstimate, BitcoinLockAmountInput, BitcoinLockEstimatePurpose, BitcoinNetwork,
};
pub use captcha::{CaptchaChallenge, CaptchaFinished, CaptchaResolution};
pub use command::{Command, CommandName, CommandRequest};
pub use endpoint::{MakerMultiaddr, MoneroNodeUrl, SyncServerUrls};
pub use event::{CommandFailure, Emitter, EngineEvent, EnginePeerQuoteProgress, MemoryUsage};
pub use storage::{
    DocumentDiagnostics, DocumentRole, RestoreJournalStatus, StorageDiagnostics,
    StorageIssueSeverity, SwapStorageIssue,
};
pub use swap_driver::{
    SwapDriverKind, SwapDriverPhase, SwapDriverSnapshot, SwapDriverTransition,
    SwapDriverTransitionKind,
};
pub use swap_record::{
    BlockedResumableSwap, PastSwap, PastSwapRow, PastSwapsPage, ReadyResumableSwap, ResumableSwap,
    StorageIssueReason, StorageKeyClass, StorageWarning, SwapStateEntry, SwapTransaction,
    SwapTransactionKind, UnreadablePastSwap,
};
pub use swap_start::{
    FailedMakerDial, LockBitcoinApproval, SwapSetupErrorKind, SwapStartContext, SwapStartProgress,
    SwapStartRequest, SwapStartResponse, SwapStartStep,
};
pub use sync::{
    ConfiguredSyncSummary, SyncChangeset, SyncLastConfirmation, SyncLocalState,
    SyncReplicaCoverage, SyncReplicaState, SyncReplicaTarget, SyncServerFailure,
    SyncServerFailureReason, SyncServerHealth, SyncServerSummary, SyncStartupCoverage,
    SyncStartupTargetState, SyncSummary,
};
pub use wallet::{
    BitcoinWalletStatus, SeedPhrase, SupportAuthorization, WalletBackupExport,
    WalletOperationCompletion, WalletOperationKind, WalletOperationOutcome, WalletOperationStarted,
    WalletReady, WalletTransaction, WalletTransactionConfirmation, WalletTransactionSwap,
};
pub use wallet_setup::{
    RememberedWallet, SeedChoiceError, WalletSetupChoice, WalletSetupRequest, WalletSetupResponse,
    WalletSetupRoute, WalletSetupStep,
};
pub use withdraw::{
    BitcoinWithdrawDetails, BitcoinWithdrawDiscardReason, BitcoinWithdrawRequest,
    BitcoinWithdrawStep,
};

#[cfg(test)]
wasm_bindgen_test::wasm_bindgen_test_configure!(run_in_dedicated_worker);

#[cfg(test)]
mod tests;
