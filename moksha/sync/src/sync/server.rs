use super::{inventory::RemoteInventory, BlobId, ServerId, SYNC_INTERVAL};
use anyhow::{bail, Context, Result};
use moksha_protocol::{SyncServerFailure, SyncServerFailureReason};
use sha2::{Digest, Sha256};
use std::{collections::BTreeSet, time::Duration};
use web_time::Instant;

fn server_id(url: &str) -> ServerId {
    ServerId(Sha256::digest(url.as_bytes()).into())
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct ConfiguredServer {
    pub(super) id: ServerId,
    pub(super) url: String,
}

impl ConfiguredServer {
    pub(super) fn new(url: String) -> Self {
        Self {
            id: server_id(&url),
            url,
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) enum ServerHealth {
    Unchecked,
    Healthy {
        inventory: RemoteInventory,
        confirmed_at_ms: i64,
    },
    Rechecking { last_confirmed_at_ms: i64 },
    Unavailable {
        failure: SyncServerFailure,
        attempt: u32,
        retry_at: Instant,
        last_confirmed_at_ms: Option<i64>,
    },
    Untrusted {
        failure: SyncServerFailure,
        last_confirmed_at_ms: Option<i64>,
    },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Listing {
    Idle,
    Due,
    Scheduled(Instant),
    InFlight,
    Suspended,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum UploadRefusal {
    NotWhitelisted,
    QuotaExceeded,
}

impl UploadRefusal {
    pub(super) fn from_failure(reason: &SyncServerFailureReason) -> Option<Self> {
        match reason {
            SyncServerFailureReason::Http { status: 403 } => Some(Self::NotWhitelisted),
            SyncServerFailureReason::Http { status: 413 } => Some(Self::QuotaExceeded),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum UploadState {
    Allowed,
    Paused {
        refusal: UploadRefusal,
        until: Instant,
    },
    Retrying {
        refusal: UploadRefusal,
    },
}

impl UploadState {
    pub(super) fn refusal(&self) -> Option<UploadRefusal> {
        match self {
            Self::Allowed => None,
            Self::Paused { refusal, .. } | Self::Retrying { refusal } => Some(*refusal),
        }
    }
}

pub(super) struct ServerState {
    pub(super) configured: ConfiguredServer,
    pub(super) health: ServerHealth,
    listing: Listing,
    pub(super) uploads: UploadState,
    pub(super) missing_fetches: BTreeSet<BlobId>,
}

impl ServerState {
    pub(super) fn new(configured: ConfiguredServer) -> Self {
        Self {
            configured,
            health: ServerHealth::Unchecked,
            listing: Listing::Idle,
            uploads: UploadState::Allowed,
            missing_fetches: BTreeSet::new(),
        }
    }

    pub(super) fn current_inventory(&self) -> Option<&RemoteInventory> {
        let ServerHealth::Healthy { inventory, .. } = &self.health else {
            return None;
        };
        Some(inventory)
    }

    pub(super) fn has_answered(&self) -> bool {
        !matches!(self.health, ServerHealth::Unchecked)
    }

    fn last_confirmed_at_ms(&self) -> Option<i64> {
        match &self.health {
            ServerHealth::Unchecked => None,
            ServerHealth::Healthy {
                confirmed_at_ms, ..
            } => Some(*confirmed_at_ms),
            ServerHealth::Rechecking {
                last_confirmed_at_ms,
            } => Some(*last_confirmed_at_ms),
            ServerHealth::Unavailable {
                last_confirmed_at_ms,
                ..
            }
            | ServerHealth::Untrusted {
                last_confirmed_at_ms,
                ..
            } => *last_confirmed_at_ms,
        }
    }

    pub(super) fn list_due(&self) -> bool {
        matches!(self.listing, Listing::Due)
    }

    pub(super) fn list_in_flight(&self) -> bool {
        matches!(self.listing, Listing::InFlight)
    }

    pub(super) fn deadlines(&self) -> [Option<Instant>; 2] {
        let next_list_at = if let Listing::Scheduled(at) = self.listing {
            Some(at)
        } else {
            None
        };
        let next_upload_at = if let UploadState::Paused { until, .. } = self.uploads {
            Some(until)
        } else {
            None
        };
        [next_list_at, next_upload_at]
    }

    pub(super) fn begin_cycle(&mut self, now: Instant) {
        self.uploads = match self.uploads {
            UploadState::Paused { refusal, until } if until <= now => {
                UploadState::Retrying { refusal }
            }
            uploads => uploads,
        };
        self.listing = match self.listing {
            Listing::Idle => Listing::Due,
            Listing::Scheduled(at) if at <= now => Listing::Due,
            listing => listing,
        };
    }

    pub(super) fn start_list(&mut self) {
        self.listing = Listing::InFlight;
    }

    pub(super) fn recheck_inventory(&mut self) -> Result<()> {
        let ServerHealth::Healthy {
            confirmed_at_ms, ..
        } = &self.health
        else {
            bail!("A sync server that is not healthy rechecked its inventory");
        };
        self.health = ServerHealth::Rechecking {
            last_confirmed_at_ms: *confirmed_at_ms,
        };
        self.listing = Listing::Due;
        Ok(())
    }

    pub(super) fn refuse_uploads(&mut self, refusal: UploadRefusal, until: Instant) {
        self.uploads = UploadState::Paused { refusal, until };
    }

    pub(super) fn allow_uploads(&mut self) {
        self.uploads = UploadState::Allowed;
    }

    pub(super) fn record_upload_accepted(&mut self) {
        if self.uploads.refusal() == Some(UploadRefusal::NotWhitelisted) {
            self.uploads = UploadState::Allowed;
        }
    }

    pub(super) fn record_success(
        &mut self,
        inventory: RemoteInventory,
        confirmed_at_ms: i64,
        now: Instant,
    ) {
        self.missing_fetches
            .retain(|blob_id| inventory.contains_key(blob_id));
        self.health = ServerHealth::Healthy {
            inventory,
            confirmed_at_ms,
        };
        self.listing = Listing::Scheduled(now + SYNC_INTERVAL);
    }

    pub(super) fn record_unavailable(
        &mut self,
        failure: SyncServerFailure,
        now: Instant,
        delay: Duration,
    ) -> Result<()> {
        let earlier_attempts = if let ServerHealth::Unavailable { attempt, .. } = &self.health {
            *attempt
        } else {
            0
        };
        let last_confirmed_at_ms = self.last_confirmed_at_ms();
        let retry_at = now + delay;
        self.health = ServerHealth::Unavailable {
            failure,
            attempt: earlier_attempts
                .checked_add(1)
                .context("The sync retry counter overflowed")?,
            retry_at,
            last_confirmed_at_ms,
        };
        self.listing = Listing::Scheduled(retry_at);
        Ok(())
    }

    pub(super) fn record_untrusted(&mut self, failure: SyncServerFailure) {
        let last_confirmed_at_ms = self.last_confirmed_at_ms();
        self.health = ServerHealth::Untrusted {
            failure,
            last_confirmed_at_ms,
        };
        self.listing = Listing::Suspended;
        self.uploads = UploadState::Allowed;
    }

    #[cfg(test)]
    pub(super) fn schedule_list_at(&mut self, at: Instant) {
        self.listing = Listing::Scheduled(at);
    }
}
