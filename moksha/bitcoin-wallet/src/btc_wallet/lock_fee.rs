#[derive(Debug, thiserror::Error)]
pub enum LockFundsError {
    #[error("The wallet has no Bitcoin that a lock can spend")]
    NothingSpendable,
    #[error("The wallet can spend {available}, not the on-chain backup fee {backup_fee}")]
    BackupFeeTooHigh {
        available: Amount,
        backup_fee: Amount,
    },
    #[error("The wallet can spend {available}, not {lock}")]
    LockTooHigh { available: Amount, lock: Amount },
    #[error("The lock of {lock} needs a fee of {needed}, but only {rest} is left")]
    FeeTooHigh {
        lock: Amount,
        needed: Amount,
        rest: Amount,
    },
}

use super::fee::{estimate_fee_for_target, status_fee_rate};
use super::{reserved, FEE_TARGET_BLOCK};
use crate::wallet;
use anyhow::{bail, Context, Result};
use bdk_wallet::bitcoin::{Address, Amount, FeeRate, Network, ScriptBuf, Weight};
use bitcoin_wallet::{dummy_drain, estimate_fee, ApolloOutputShape};

pub async fn swap_lock_fee(
    wallet: &wallet::BitcoinWallet,
    network: Network,
    lock: Amount,
    change: Address,
    apollo: Option<(Address, Amount)>,
) -> Result<Amount> {
    use bdk_wallet::bitcoin::hashes::Hash;
    use bdk_wallet::bitcoin::WScriptHash;
    use swap_core::bitcoin::{TxLock, MAX_TX_LOCK_INPUTS};

    let fee_rate = status_fee_rate(wallet).await?;

    let (spendable, _) = wallet.with_wallet(|wallet| {
        dummy_drain(
            wallet,
            TxLock::script_size(),
            Some(MAX_TX_LOCK_INPUTS),
            None,
            &reserved(),
        )
    })??;
    let Some(available) = spendable else {
        bail!(LockFundsError::NothingSpendable);
    };
    let available = match &apollo {
        Some((_, tx_apollo_fee)) => {
            available
                .checked_sub(*tx_apollo_fee)
                .ok_or(LockFundsError::BackupFeeTooHigh {
                    available,
                    backup_fee: *tx_apollo_fee,
                })?
        }
        None => available,
    };

    let lock_address =
        Address::from_script(&ScriptBuf::new_p2wsh(&WScriptHash::all_zeros()), network)
            .context("Could not make the placeholder lock address")?;

    let needed_fee = |fee: Amount| -> Result<Amount> {
        let psbt = wallet.with_wallet(|w| match &apollo {
            Some((apollo_address, tx_apollo_fee)) => bitcoin_wallet::build_psbt_with_apollo_output(
                w,
                network,
                lock_address.clone(),
                lock,
                apollo_address.clone(),
                *tx_apollo_fee,
                fee,
                Some(change.clone()),
                Some(MAX_TX_LOCK_INPUTS),
                &reserved(),
            ),
            None => bitcoin_wallet::build_psbt(
                w,
                network,
                lock_address.clone(),
                lock,
                fee,
                Some(change.clone()),
                Some(MAX_TX_LOCK_INPUTS),
                &reserved(),
            ),
        })??;
        let weight = bitcoin_wallet::estimated_signed_p2wpkh_weight(&psbt.unsigned_tx);

        estimate_fee(weight, Some(lock), fee_rate, FeeRate::BROADCAST_MIN)
    };

    let mut fee = Amount::ZERO;
    for _ in 0..=MAX_TX_LOCK_INPUTS {
        let total = lock
            .checked_add(fee)
            .context("The lock amount and its fee overflow")?;
        if total > available {
            let rest = available
                .checked_sub(lock)
                .ok_or(LockFundsError::LockTooHigh { available, lock })?;
            let needed = needed_fee(rest)?;
            if needed > rest {
                bail!(LockFundsError::FeeTooHigh { lock, needed, rest });
            }

            return Ok(rest);
        }

        let needed = needed_fee(fee)?;
        if needed <= fee {
            return Ok(fee);
        }
        fee = needed;
    }

    bail!("The lock fee did not settle after {MAX_TX_LOCK_INPUTS} rounds")
}

pub struct LockAmountEstimate {
    pub entered: Amount,
    pub lock: Amount,
    pub fee: Amount,
    pub apollo_fee: Option<Amount>,
}

pub(crate) async fn apollo_fee(
    wallet: &wallet::BitcoinWallet,
    enable_apollo: bool,
) -> Result<Option<Amount>> {
    if !enable_apollo {
        return Ok(None);
    }
    let fee = estimate_fee_for_target(
        wallet,
        swap_bob::apollo::TX_APOLLO_TARGET_BLOCKS,
        swap_bob::apollo::tx_apollo_max_weight(),
        None,
    )
    .await
    .context("Could not estimate the on-chain backup fee")?;

    Ok(Some(fee))
}

pub(crate) fn apollo_output_shape(apollo_fee: Option<Amount>) -> Option<ApolloOutputShape> {
    use swap_core::bitcoin::TxLock;

    apollo_fee.map(|amount| ApolloOutputShape {
        script_size: P2WPKH_SCRIPT_SIZE,
        amount,
        change_script_size: TxLock::script_size(),
    })
}

const P2WPKH_SCRIPT_SIZE: usize = 22;

fn lock_weight(apollo_fee: Option<Amount>) -> Weight {
    use swap_core::bitcoin::TxLock;

    match apollo_fee {
        Some(_) => {
            TxLock::weight()
                + bdk_wallet::bitcoin::TxOut {
                    value: Amount::ZERO,
                    script_pubkey: ScriptBuf::from(vec![0u8; P2WPKH_SCRIPT_SIZE]),
                }
                .weight()
        }
        None => TxLock::weight(),
    }
}

pub async fn estimate_lock_amount(
    wallet: &wallet::BitcoinWallet,
    enable_apollo: bool,
    input: moksha_protocol::BitcoinLockAmountInput,
) -> Result<LockAmountEstimate> {
    use moksha_protocol::BitcoinLockAmountInput;

    let apollo_fee = apollo_fee(wallet, enable_apollo).await?;
    let weight = lock_weight(apollo_fee);
    let backup = apollo_fee.unwrap_or(Amount::ZERO);

    match input {
        BitcoinLockAmountInput::Entered { entered_sats } => {
            let entered = Amount::from_sat(entered_sats);
            let budget = entered
                .checked_sub(backup)
                .context("The estimated fees exceed the entered amount")?;
            let fee_rate = status_fee_rate(wallet).await?;
            let lock_fee = |lock: u64| -> Result<u64> {
                let fee = estimate_fee(
                    weight,
                    Some(Amount::from_sat(lock)),
                    fee_rate,
                    FeeRate::BROADCAST_MIN,
                )?;
                Ok(fee.to_sat())
            };
            let smallest = bitcoin_wallet::DUST_AMOUNT.to_sat() + 1;
            let lock = Amount::from_sat(largest_lock(budget.to_sat(), smallest, lock_fee)?);
            let fee = entered
                .checked_sub(lock)
                .context("The lock exceeds the entered amount")?;

            Ok(LockAmountEstimate {
                entered,
                lock,
                fee,
                apollo_fee,
            })
        }
        BitcoinLockAmountInput::Locked { lock_sats } => {
            let lock = Amount::from_sat(lock_sats);
            let lock_fee =
                estimate_fee_for_target(wallet, FEE_TARGET_BLOCK, weight, Some(lock)).await?;
            let fee = lock_fee.checked_add(backup).context("The fees overflow")?;
            let entered = lock
                .checked_add(fee)
                .context("The fee-inclusive Bitcoin amount exceeds the amount limit")?;

            Ok(LockAmountEstimate {
                entered,
                lock,
                fee,
                apollo_fee,
            })
        }
    }
}

const LARGEST_LOCK_ROUNDS: usize = 8;

fn largest_lock(budget: u64, smallest: u64, fee: impl Fn(u64) -> Result<u64>) -> Result<u64> {
    let fits = |lock: u64| -> Result<bool> {
        let total = lock
            .checked_add(fee(lock)?)
            .context("The lock and its fee overflow")?;
        Ok(total <= budget)
    };
    if budget < smallest {
        bail!("The estimated fees exceed the entered amount");
    }

    let mut hi = budget;
    for _ in 0..LARGEST_LOCK_ROUNDS {
        if fits(hi)? {
            return Ok(hi);
        }
        let lo = budget.saturating_sub(fee(hi)?).max(smallest);
        if !fits(lo)? {
            if lo == smallest {
                bail!("The estimated fees exceed the entered amount");
            }
            hi = lo;
            continue;
        }

        let mut lo = lo;
        while hi - lo > 1 {
            let mid = lo + (hi - lo) / 2;
            if fits(mid)? {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        return Ok(lo);
    }

    bail!("The lock for the entered amount did not settle after {LARGEST_LOCK_ROUNDS} rounds")
}

#[cfg(test)]
mod tests;
