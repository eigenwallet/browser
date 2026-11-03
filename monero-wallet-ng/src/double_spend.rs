//! Locate sufficiently confirmed conflicting inputs without wallet-output scanning.

use crate::rpc::{IsKeyImageSpent, KeyImageSpentStatus};
use anyhow::{Context, Result, ensure};
use monero_interface::{ProvidesBlockchainMeta, ProvidesScannableBlocks, ScannableBlock};
use monero_oxide_wallet::transaction::{Input, NotPruned, Transaction};

const BLOCKS_PER_BATCH: usize = 10;

/// Scans from `restore_height` to the latest sufficiently confirmed block for a conflict; this can take a long time.
/// The caller must first establish that an input is blockchain-spent using the trusted daemon.
/// Absence from the searched range does not establish finality and returns false.
pub async fn has_confirmed_conflict<P>(
    provider: &P,
    original_tx: [u8; 32],
    key_images: &[[u8; 32]],
    restore_height: usize,
    required_confirmations: usize,
) -> Result<bool>
where
    P: ProvidesBlockchainMeta + ProvidesScannableBlocks,
{
    ensure!(
        required_confirmations > 0,
        "Rebuild confirmations must be positive"
    );
    let tip = provider.latest_block_number().await?;
    ensure!(
        restore_height <= tip,
        "Conflict-search restore height {restore_height} exceeds Monero chain tip {tip}"
    );
    let Some(last_eligible_height) = tip.checked_sub(required_confirmations - 1) else {
        // Too few blocks have elapsed for any conflict to have the required confirmations.
        return Ok(false);
    };

    let mut start = restore_height;
    let mut previous_hash = None;
    while start <= last_eligible_height {
        let end = start
            .saturating_add(BLOCKS_PER_BATCH - 1)
            .min(last_eligible_height);
        let blocks = provider.contiguous_scannable_blocks(start..=end).await?;
        ensure!(
            blocks.len() == end - start + 1,
            "Incomplete conflict-search block batch"
        );
        for (offset, block) in blocks.into_iter().enumerate() {
            let height = start + offset;
            ensure!(
                block.block.number() == height,
                "Unexpected conflict-search block height"
            );
            if let Some(previous_hash) = previous_hash {
                ensure!(
                    block.block.header.previous == previous_hash,
                    "Monero chain changed between conflict-search blocks"
                );
            }
            previous_hash = Some(block.block.hash());
            if !contains_conflict(&block, original_tx, key_images)? {
                continue;
            }

            // The search may take time: verify both depth and canonical identity again.
            let current_tip = provider.latest_block_number().await?;
            let current_depth = current_tip
                .checked_sub(height)
                .context("Monero chain moved below the conflicting block during verification")?;
            ensure!(
                current_depth >= required_confirmations - 1,
                "Monero conflicting spend lost the required confirmation depth during verification"
            );
            let canonical = provider
                .scannable_block_by_number(height)
                .await
                .context("Failed to recheck conflicting spend's canonical block")?;
            ensure!(
                canonical.block.hash() == block.block.hash(),
                "Monero conflicting spend's block changed during verification"
            );
            return Ok(true);
        }
        if end == last_eligible_height {
            break;
        }
        start = end + 1;
    }
    if let Some(last_hash) = previous_hash {
        let canonical = provider
            .scannable_block_by_number(last_eligible_height)
            .await
            .context("Failed to recheck conflict-search checkpoint")?;
        ensure!(
            canonical.block.hash() == last_hash,
            "Monero conflict-search checkpoint changed during verification"
        );
    }
    Ok(false)
}

fn contains_conflict(
    block: &ScannableBlock,
    original_tx: [u8; 32],
    key_images: &[[u8; 32]],
) -> Result<bool> {
    ensure!(
        block.block.transactions.len() == block.transactions.len(),
        "Incomplete conflict-search transaction list"
    );
    Ok(block.block.transactions.iter().zip(&block.transactions).any(|(hash, tx)| {
        *hash != original_tx && tx.prefix().inputs.iter().any(|input| {
            matches!(input, Input::ToKey { key_image, .. } if key_images.contains(&key_image.to_bytes()))
        })
    }))
}

pub fn tx_key_images(tx: &Transaction<NotPruned>) -> Vec<[u8; 32]> {
    tx.prefix()
        .inputs
        .iter()
        .filter_map(|input| match input {
            Input::ToKey { key_image, .. } => Some(key_image.to_bytes()),
            Input::Gen(_) => None,
        })
        .collect()
}

pub fn any_confirmed_spent(statuses: &[KeyImageSpentStatus]) -> bool {
    statuses
        .iter()
        .any(|status| matches!(status, KeyImageSpentStatus::SpentInBlockchain))
}

pub async fn has_input_confirmed_spent(
    provider: &impl IsKeyImageSpent,
    tx: &Transaction<NotPruned>,
) -> Result<bool> {
    let statuses = provider
        .is_key_image_spent(&tx_key_images(tx))
        .await
        .context("Failed to query key image spend status")?;

    Ok(any_confirmed_spent(&statuses))
}

pub async fn has_confirmed_double_spent<P>(
    provider: &P,
    tx: &Transaction<NotPruned>,
    restore_height: u64,
    required_confirmations: u64,
) -> Result<bool>
where
    P: IsKeyImageSpent + ProvidesBlockchainMeta + ProvidesScannableBlocks,
{
    ensure!(
        required_confirmations > 0,
        "Rebuild confirmations must be positive"
    );
    if !has_input_confirmed_spent(provider, tx).await? {
        return Ok(false);
    }

    has_confirmed_conflict(
        provider,
        tx.hash(),
        &tx_key_images(tx),
        usize::try_from(restore_height).context("Restore height exceeds usize")?,
        usize::try_from(required_confirmations).context("Rebuild confirmations exceed usize")?,
    )
    .await
    .context("Failed to establish confirmed Monero input conflict depth")
}

#[cfg(test)]
mod tests {
    use super::any_confirmed_spent;
    use crate::rpc::KeyImageSpentStatus;

    #[test]
    fn no_statuses_is_not_a_confirmed_spend() {
        assert!(!any_confirmed_spent(&[]));
    }

    #[test]
    fn unspent_is_not_a_confirmed_spend() {
        assert!(!any_confirmed_spent(&[KeyImageSpentStatus::Unspent]));
    }

    #[test]
    fn pool_spend_is_not_a_confirmed_spend() {
        assert!(!any_confirmed_spent(&[KeyImageSpentStatus::SpentInPool]));
        assert!(!any_confirmed_spent(&[
            KeyImageSpentStatus::Unspent,
            KeyImageSpentStatus::SpentInPool,
        ]));
    }

    #[test]
    fn blockchain_spend_is_a_confirmed_spend() {
        assert!(any_confirmed_spent(&[
            KeyImageSpentStatus::SpentInBlockchain
        ]));
        assert!(any_confirmed_spent(&[
            KeyImageSpentStatus::Unspent,
            KeyImageSpentStatus::SpentInPool,
            KeyImageSpentStatus::SpentInBlockchain,
        ]));
    }
}
