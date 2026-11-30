use super::{
    format_blob_id, format_server_id,
    inventory::{remote_blobs, Inventory, RemoteInventories},
    server::{ServerHealth, ServerState, UploadRefusal},
    BlobId, ServerId,
};
use anyhow::{Context, Result};
use moksha_protocol::{
    ConfiguredSyncSummary, SyncChangeset, SyncLastConfirmation, SyncLocalState,
    SyncReplicaCoverage, SyncReplicaState, SyncReplicaTarget, SyncServerHealth, SyncServerSummary,
    SyncStartupCoverage, SyncStartupTargetState,
};
use std::collections::{BTreeMap, BTreeSet};
use web_time::Instant;

pub(super) fn configured_summary(
    inventory: &Inventory,
    servers: &[ServerState],
    startup_cutoff: &BTreeSet<BlobId>,
    downloading: &BTreeMap<BlobId, ServerId>,
    uploading: &BTreeSet<(ServerId, BlobId)>,
    now: Instant,
) -> Result<ConfiguredSyncSummary> {
    let listed = servers
        .iter()
        .filter_map(|server| {
            server
                .current_inventory()
                .map(|inventory| (server.configured.id, inventory.clone()))
        })
        .collect::<RemoteInventories>();
    let remote = remote_blobs(&listed)?;
    let blob_ids = remote
        .keys()
        .chain(inventory.blobs.keys())
        .copied()
        .collect::<BTreeSet<_>>();
    let mut rows = Vec::with_capacity(blob_ids.len());
    for blob_id in blob_ids {
        let have = inventory.blobs.get(&blob_id);
        let remote = remote.get(&blob_id);
        let (created_at_ms, size_bytes) = if let Some(have) = have {
            (
                have.created_at_ms,
                u64::try_from(have.encrypted.len())
                    .context("An encrypted Automerge change is too large to summarize")?,
            )
        } else {
            let remote = remote.context("A listed blob is absent from the remote inventory")?;
            let created_at_ms = remote
                .sources
                .values()
                .map(|listed| listed.created_at_ms)
                .min()
                .context("A remote blob has no source server")?;
            (created_at_ms, remote.size_bytes)
        };
        let source_count = u32::try_from(remote.map_or(0, |blob| blob.sources.len()))
            .context("Too many sync servers advertise one blob")?;
        let local = if let Some(server_id) = downloading.get(&blob_id) {
            SyncLocalState::Downloading {
                from_server_id: format_server_id(*server_id),
                source_count,
            }
        } else if let Some(have) = have {
            SyncLocalState::Applied {
                authored_here: have.authored_here,
                received_remotely: have.received_remotely,
            }
        } else if inventory.skipped.contains(&blob_id) {
            SyncLocalState::Skipped
        } else {
            SyncLocalState::Missing { source_count }
        };
        let targets = servers
            .iter()
            .map(|server| {
                let state = match &server.health {
                    ServerHealth::Healthy {
                        inventory,
                        confirmed_at_ms,
                    } => {
                        if let Some(listed) = inventory.get(&blob_id) {
                            SyncReplicaState::Present {
                                server_created_at_ms: listed.created_at_ms,
                                confirmed_at_ms: *confirmed_at_ms,
                            }
                        } else if uploading.contains(&(server.configured.id, blob_id)) {
                            SyncReplicaState::Uploading
                        } else {
                            SyncReplicaState::Missing
                        }
                    }
                    ServerHealth::Unchecked | ServerHealth::Rechecking { .. } => {
                        SyncReplicaState::Unknown
                    }
                    ServerHealth::Unavailable { .. } => SyncReplicaState::Unavailable,
                    ServerHealth::Untrusted { .. } => SyncReplicaState::Untrusted,
                };
                SyncReplicaTarget {
                    server_id: format_server_id(server.configured.id),
                    state,
                }
            })
            .collect::<Vec<_>>();
        let replicas = SyncReplicaCoverage {
            confirmed_targets: count_targets(&targets, |state| {
                matches!(state, SyncReplicaState::Present { .. })
            })?,
            configured_targets: u32::try_from(targets.len())
                .context("Too many configured synchronization targets")?,
            missing_targets: count_targets(&targets, |state| {
                matches!(state, SyncReplicaState::Missing)
            })?,
            uploading_targets: count_targets(&targets, |state| {
                matches!(state, SyncReplicaState::Uploading)
            })?,
            unconfirmed_targets: count_targets(&targets, |state| {
                matches!(
                    state,
                    SyncReplicaState::Unknown
                        | SyncReplicaState::Unavailable
                        | SyncReplicaState::Untrusted
                )
            })?,
        };
        rows.push(SyncChangeset {
            blob_id: format_blob_id(&blob_id),
            created_at_ms,
            encrypted_size_bytes: size_bytes,
            local,
            replicas,
            servers: targets,
        });
    }
    rows.sort_by(|left, right| {
        right
            .created_at_ms
            .cmp(&left.created_at_ms)
            .then_with(|| left.blob_id.cmp(&right.blob_id))
    });

    let server_summaries = servers
        .iter()
        .map(|server| server_summary(server, startup_cutoff, now))
        .collect::<Result<Vec<_>>>()?;
    let startup = SyncStartupCoverage {
        confirmed_targets: count_startup_targets(&server_summaries, |state| {
            matches!(state, SyncStartupTargetState::Confirmed)
        })?,
        configured_targets: u32::try_from(server_summaries.len())
            .context("Too many configured synchronization targets")?,
        missing_targets: count_startup_targets(&server_summaries, |state| {
            matches!(state, SyncStartupTargetState::Missing)
        })?,
        unconfirmed_targets: count_startup_targets(&server_summaries, |state| {
            matches!(state, SyncStartupTargetState::Unconfirmed)
        })?,
    };

    Ok(ConfiguredSyncSummary {
        servers: server_summaries,
        startup,
        rows,
    })
}

fn count_targets(
    targets: &[SyncReplicaTarget],
    predicate: impl Fn(&SyncReplicaState) -> bool,
) -> Result<u32> {
    u32::try_from(
        targets
            .iter()
            .filter(|target| predicate(&target.state))
            .count(),
    )
    .context("Too many synchronization targets to summarize")
}

fn count_startup_targets(
    servers: &[SyncServerSummary],
    predicate: impl Fn(SyncStartupTargetState) -> bool,
) -> Result<u32> {
    u32::try_from(
        servers
            .iter()
            .filter(|server| predicate(server.startup))
            .count(),
    )
    .context("Too many startup synchronization targets to summarize")
}

fn server_summary(
    server: &ServerState,
    startup_cutoff: &BTreeSet<BlobId>,
    now: Instant,
) -> Result<SyncServerSummary> {
    let startup = if let Some(inventory) = server.current_inventory() {
        if startup_cutoff
            .iter()
            .all(|blob_id| inventory.contains_key(blob_id))
        {
            SyncStartupTargetState::Confirmed
        } else {
            SyncStartupTargetState::Missing
        }
    } else {
        SyncStartupTargetState::Unconfirmed
    };
    let health = match &server.health {
        ServerHealth::Unchecked => SyncServerHealth::Checking {
            last_confirmation: SyncLastConfirmation::Never,
        },
        ServerHealth::Rechecking {
            last_confirmed_at_ms,
        } => SyncServerHealth::Checking {
            last_confirmation: SyncLastConfirmation::At {
                confirmed_at_ms: *last_confirmed_at_ms,
            },
        },
        ServerHealth::Healthy {
            confirmed_at_ms, ..
        } => SyncServerHealth::Healthy {
            confirmed_at_ms: *confirmed_at_ms,
        },
        ServerHealth::Unavailable {
            failure,
            attempt,
            retry_at,
            last_confirmed_at_ms,
        } => {
            let retry_in_ms = u64::try_from(retry_at.saturating_duration_since(now).as_millis())
                .context("The sync retry delay is too large to summarize")?;
            SyncServerHealth::Unavailable {
                failure: failure.clone(),
                retry_attempt: *attempt,
                retry_in_ms,
                last_confirmation: last_confirmation(*last_confirmed_at_ms),
            }
        }
        ServerHealth::Untrusted {
            failure,
            last_confirmed_at_ms,
        } => SyncServerHealth::Untrusted {
            failure: failure.clone(),
            last_confirmation: last_confirmation(*last_confirmed_at_ms),
        },
    };
    Ok(SyncServerSummary {
        server_id: format_server_id(server.configured.id),
        url: server.configured.url.clone(),
        whitelist_pending: server.uploads.refusal() == Some(UploadRefusal::NotWhitelisted),
        quota_exceeded: server.uploads.refusal() == Some(UploadRefusal::QuotaExceeded),
        health,
        startup,
    })
}

fn last_confirmation(confirmed_at_ms: Option<i64>) -> SyncLastConfirmation {
    match confirmed_at_ms {
        Some(confirmed_at_ms) => SyncLastConfirmation::At { confirmed_at_ms },
        None => SyncLastConfirmation::Never,
    }
}

#[cfg(test)]
mod tests;
