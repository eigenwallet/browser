use crate::swap_record::{StorageIssueReason, StorageKeyClass};
use serde::Serialize;
use typeshare::typeshare;
use uuid::Uuid;

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct StorageDiagnostics {
    pub documents: Vec<DocumentDiagnostics>,
    pub restore_journal: RestoreJournalStatus,
    pub swap_issues: Vec<SwapStorageIssue>,
}

#[typeshare]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DocumentRole {
    Seeds,
    Swaps,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct DocumentDiagnostics {
    pub role: DocumentRole,
    pub file: String,
    #[typeshare(serialized_as = "number")]
    pub bytes: u64,
    pub durable: bool,
    #[typeshare(serialized_as = "number")]
    pub unflushed_bytes: u64,
    pub last_flush_error: Option<String>,
    pub records: u32,
    pub changes: u32,
    pub ours_changes: u32,
    pub skipped_blobs: u32,
    pub heads: u32,
    pub missing_deps: u32,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum RestoreJournalStatus {
    Empty,
    Staged {
        #[typeshare(serialized_as = "number")]
        bytes: u64,
    },
    Committed {
        #[typeshare(serialized_as = "number")]
        bytes: u64,
    },
}

#[typeshare]
#[derive(Clone, Copy, Debug, Ord, PartialOrd, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum StorageIssueSeverity {
    Warning,
    Blocked,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct SwapStorageIssue {
    #[typeshare(serialized_as = "Option<string>")]
    pub swap_id: Option<Uuid>,
    pub key_class: StorageKeyClass,
    pub reason: StorageIssueReason,
    pub severity: StorageIssueSeverity,
}
