use serde::Serialize;
use typeshare::typeshare;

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
