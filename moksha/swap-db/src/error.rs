use moksha_protocol::StorageIssueReason;
use moksha_store::document::DocumentError;
use uuid::Uuid;

#[derive(Debug, thiserror::Error)]
pub enum SwapDbError {
    #[error(transparent)]
    Document(#[from] DocumentError),
    #[error(transparent)]
    Automerge(#[from] automerge::AutomergeError),
    #[error("The state clock lock was poisoned")]
    StateClockPoisoned,
    #[error("Swap {swap_id} is blocked: {reason:?}")]
    BlockedSwap {
        swap_id: Uuid,
        reason: StorageIssueReason,
    },
    #[error("Backup contains invalid or conflicting swap data: {0}")]
    InvalidBackupData(String),
    #[error("Invalid swap document key: {0}")]
    InvalidDocumentKey(String),
    #[error("{0}")]
    InvalidData(String),
    #[error(transparent)]
    Serde(#[from] serde_json::Error),
}
