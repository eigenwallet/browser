use super::conflict_policy::{
    latest_stamp, observe_stamped, resolve_lww, Resolution, StampedValue,
};
use super::scan::policy_error;
use crate::document_keys::{SwapDocumentKey, SwapField, WriteStamp};
use crate::SwapDbError;
use automerge::transaction::Transactable;
use automerge::{ActorId, AutoCommit, ReadDoc, ROOT};
use swap_core::bitcoin::Txid;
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
) -> Result<Option<ApolloProgress>, SwapDbError> {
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
        .map(|value| serde_json::from_str::<ApolloProgress>(&value).map_err(SwapDbError::from))
        .transpose()
}

pub(super) fn apollo_txid_in(
    document: &AutoCommit,
    swap_id: Uuid,
) -> Result<Option<Txid>, SwapDbError> {
    let observation = observe_stamped(document, &apollo_progress_key(swap_id))?;
    let Ok(Resolution {
        value: Some(value), ..
    }) = resolve_lww(observation)
    else {
        return Ok(None);
    };
    match serde_json::from_str::<ApolloProgress>(&value) {
        Ok(ApolloProgress::Abandoned(_)) | Err(_) => Ok(None),
        Ok(progress) => Ok(Some(progress.tx().compute_txid())),
    }
}

pub(super) fn put_apollo_progress(
    document: &mut AutoCommit,
    swap_id: Uuid,
    stamp: WriteStamp,
    progress: &ApolloProgress,
) -> Result<(), SwapDbError> {
    let value = serde_json::to_string(progress)?;
    let stored = StampedValue::new(stamp, value).encode()?;
    document.put(ROOT, apollo_progress_key(swap_id).encode()?, stored)?;
    Ok(())
}

pub(super) fn after_stored_stamp(
    document: &AutoCommit,
    swap_id: Uuid,
    stamp: WriteStamp,
    actor: &ActorId,
) -> Result<WriteStamp, SwapDbError> {
    let key = apollo_progress_key(swap_id);
    let Some(stored) = latest_stamp(observe_stamped(document, &key)?)
        .map_err(|error| policy_error("Apollo progress", error))?
    else {
        return Ok(stamp);
    };
    if stored.order() < stamp.order() {
        return Ok(stamp);
    }
    let micros = stored.order().micros().checked_add(1).ok_or_else(|| {
        SwapDbError::InvalidData("The Apollo progress timestamp range is exhausted".to_owned())
    })?;
    WriteStamp::new(micros, actor.clone())
}

pub(super) fn apollo_swap_ids(document: &AutoCommit) -> Vec<Uuid> {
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
    swap_ids
}
