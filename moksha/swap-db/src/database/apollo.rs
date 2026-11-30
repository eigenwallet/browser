use super::conflict_policy::{latest_stamp, observe_stamped, resolve_lww, StampedValue};
use super::scan::policy_error;
use crate::document_keys::{SwapDocumentKey, SwapField, WriteStamp};
use anyhow::{Context, Result};
use automerge::transaction::Transactable;
use automerge::{ActorId, AutoCommit, ReadDoc, ROOT};
use swap_machine::bob::ApolloProgress;
use uuid::Uuid;

pub(super) fn apollo_progress_key(swap_id: Uuid) -> SwapDocumentKey {
    SwapDocumentKey::SwapField {
        swap_id,
        field: SwapField::ApolloProgress,
    }
}

pub(super) fn apollo_progress_in(
    document: &AutoCommit,
    swap_id: Uuid,
) -> Result<Option<ApolloProgress>> {
    let key = apollo_progress_key(swap_id);
    let resolution = resolve_lww(observe_stamped(document, &key)?)
        .map_err(|error| policy_error("Apollo progress", error))?;
    if resolution.used_concurrent_rule {
        tracing::warn!(
            %swap_id,
            "Concurrent Apollo progress rows, using the latest"
        );
    }
    resolution
        .value
        .map(|value| {
            serde_json::from_str::<ApolloProgress>(&value)
                .with_context(|| format!("Failed to decode the Apollo progress of swap {swap_id}"))
        })
        .transpose()
}

pub(super) fn put_apollo_progress(
    document: &mut AutoCommit,
    swap_id: Uuid,
    stamp: WriteStamp,
    progress: &ApolloProgress,
) -> Result<()> {
    let value = serde_json::to_string(progress)
        .with_context(|| format!("Failed to encode the Apollo progress of swap {swap_id}"))?;
    let stored = StampedValue::new(stamp, value).encode()?;
    document
        .put(ROOT, apollo_progress_key(swap_id).encode()?, stored)
        .map_err(Into::into)
}

pub(super) fn after_stored_stamp(
    document: &AutoCommit,
    swap_id: Uuid,
    stamp: WriteStamp,
    actor: &ActorId,
) -> Result<WriteStamp> {
    let key = apollo_progress_key(swap_id);
    let Some(stored) = latest_stamp(observe_stamped(document, &key)?)
        .map_err(|error| policy_error("Apollo progress", error))?
    else {
        return Ok(stamp);
    };
    if stored.order() < stamp.order() {
        return Ok(stamp);
    }
    let micros = stored
        .order()
        .micros()
        .checked_add(1)
        .context("The Apollo progress timestamp range is exhausted")?;
    WriteStamp::new(micros, actor.clone()).context("Could not create a document write stamp")
}

pub(super) fn apollo_swap_ids(document: &AutoCommit) -> Result<Vec<Uuid>> {
    let mut swap_ids = Vec::new();
    for encoded_key in document.keys(ROOT) {
        let Ok(SwapDocumentKey::SwapField {
            swap_id,
            field: SwapField::ApolloProgress,
        }) = SwapDocumentKey::decode(&encoded_key)
        else {
            continue;
        };
        swap_ids.push(swap_id);
    }
    Ok(swap_ids)
}
