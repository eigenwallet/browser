use super::{
    crypto::{blob_id, encrypt},
    format_blob_id, BlobId, ServerId,
};
use anyhow::{Context, Result};
use moksha_store::log::{Record, StoredRecord};
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
struct LogState {
    skipped: BTreeSet<BlobId>,
    changes: Vec<LoggedChange>,
}

#[derive(Clone)]
struct LoggedChange {
    created_at_ms: i64,
    ours: bool,
    bytes: Vec<u8>,
}

pub(super) type RemoteInventory = BTreeMap<BlobId, ListedBlob>;
pub(super) type RemoteInventories = BTreeMap<ServerId, RemoteInventory>;

pub(super) struct Inventory {
    pub(super) skipped: BTreeSet<BlobId>,
    pub(super) blobs: BTreeMap<BlobId, HaveBlob>,
}

#[derive(Clone)]
pub(super) struct HaveBlob {
    pub(super) created_at_ms: i64,
    pub(super) authored_here: bool,
    pub(super) received_remotely: bool,
    bytes: Vec<u8>,
    pub(super) encrypted: Vec<u8>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct ListedBlob {
    pub(super) blob_id: BlobId,
    pub(super) created_at_ms: i64,
    pub(super) size_bytes: u64,
}

#[derive(Debug, Eq, PartialEq)]
pub(super) struct RemoteBlob<'a> {
    pub(super) size_bytes: u64,
    pub(super) sources: BTreeMap<ServerId, &'a ListedBlob>,
}

#[derive(Deserialize)]
struct ListedBlobWire {
    blob_id: String,
    created_at_ms: i64,
    size: u64,
}

fn fold(records: &[StoredRecord]) -> Result<LogState> {
    let mut state = LogState::default();
    for stored in records {
        match &stored.record {
            Record::Change(change) => {
                let _ = u64::try_from(change.bytes.len())
                    .context("An Automerge change is too large to summarize")?;
                state.changes.push(LoggedChange {
                    created_at_ms: change.created_at_ms,
                    ours: change.ours,
                    bytes: change.bytes.clone(),
                });
            }
            Record::Baseline => {}
            Record::SkippedBlob { blob_id } => {
                state.skipped.insert(*blob_id);
            }
        }
    }
    Ok(state)
}

pub(super) fn inventory(records: &[StoredRecord], key: &[u8; 32]) -> Result<Inventory> {
    let state = fold(records)?;
    let mut blobs: BTreeMap<BlobId, HaveBlob> = BTreeMap::new();
    for change in state.changes {
        let encrypted = encrypt(key, &change.bytes)?;
        let blob_id = blob_id(&encrypted);
        if let Some(existing) = blobs.get_mut(&blob_id) {
            anyhow::ensure!(
                existing.bytes == change.bytes,
                "Two Automerge changes produced one encrypted blob id"
            );
            existing.authored_here |= change.ours;
            existing.received_remotely |= !change.ours;
            continue;
        }
        blobs.insert(
            blob_id,
            HaveBlob {
                created_at_ms: change.created_at_ms,
                authored_here: change.ours,
                received_remotely: !change.ours,
                bytes: change.bytes,
                encrypted,
            },
        );
    }
    Ok(Inventory {
        skipped: state.skipped,
        blobs,
    })
}

pub(super) fn remote_blobs(listed: &RemoteInventories) -> Result<BTreeMap<BlobId, RemoteBlob<'_>>> {
    let mut remote = BTreeMap::<BlobId, RemoteBlob<'_>>::new();
    for (server_id, inventory) in listed {
        for (blob_id, listed_blob) in inventory {
            let entry = remote.entry(*blob_id).or_insert_with(|| RemoteBlob {
                size_bytes: listed_blob.size_bytes,
                sources: BTreeMap::new(),
            });
            anyhow::ensure!(
                entry.size_bytes == listed_blob.size_bytes,
                "Sync servers disagree on the encrypted size of blob {}",
                format_blob_id(blob_id)
            );
            entry.sources.insert(*server_id, listed_blob);
        }
    }
    Ok(remote)
}

pub(super) fn pending_downloads(
    listed: &RemoteInventories,
    inventory: &Inventory,
) -> Result<Vec<BlobId>> {
    Ok(remote_blobs(listed)?
        .keys()
        .filter(|blob_id| {
            !inventory.blobs.contains_key(*blob_id) && !inventory.skipped.contains(*blob_id)
        })
        .copied()
        .collect())
}

pub(super) fn pending_uploads(
    server_id: ServerId,
    listed: &RemoteInventories,
    inventory: &Inventory,
) -> Result<Vec<BlobId>> {
    let server = listed
        .get(&server_id)
        .context("A configured sync server has no remote inventory")?;
    Ok(inventory
        .blobs
        .keys()
        .filter(|blob_id| !server.contains_key(*blob_id))
        .copied()
        .collect())
}

pub(super) fn parse_list(response: &str) -> Result<BTreeMap<BlobId, ListedBlob>> {
    let wire: Vec<ListedBlobWire> =
        serde_json::from_str(response).context("The sync server returned an invalid blob list")?;
    let mut listed = BTreeMap::new();
    for blob in wire {
        anyhow::ensure!(
            blob.created_at_ms >= 0,
            "A listed blob has a negative creation time"
        );
        let blob_id = parse_blob_id(&blob.blob_id)?;
        anyhow::ensure!(
            listed
                .insert(
                    blob_id,
                    ListedBlob {
                        blob_id,
                        created_at_ms: blob.created_at_ms,
                        size_bytes: blob.size,
                    },
                )
                .is_none(),
            "The sync server listed blob {} twice",
            format_blob_id(&blob_id)
        );
    }
    Ok(listed)
}

fn parse_blob_id(encoded: &str) -> Result<BlobId> {
    anyhow::ensure!(
        encoded.len() == 64
            && encoded
                .as_bytes()
                .iter()
                .all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f')),
        "The sync server returned an invalid blob id"
    );
    let mut blob_id = [0_u8; 32];
    for (index, byte) in blob_id.iter_mut().enumerate() {
        let start = index * 2;
        *byte = u8::from_str_radix(&encoded[start..start + 2], 16)
            .context("The sync server returned an invalid blob id")?;
    }
    Ok(blob_id)
}

#[cfg(test)]
mod tests;
