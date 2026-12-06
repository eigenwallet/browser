use super::{parse_state, StateRecord, SwapRecord};
use crate::SwapDbError;
use moksha_protocol::{
    PastSwap, PastSwapRow, SwapStateEntry, SwapTransaction, SwapTransactionKind,
    UnreadablePastSwap, WalletTransactionSwap,
};
use monero_address::MoneroAddress;
use std::collections::HashMap;
use swap_core::bitcoin::{CancelTimelock, PunishTimelock, TxLock};
use swap_core::monero::TxHash;
use swap_machine::bob::{ApolloProgress, BobState, State6};
use swap_machine::common::State;
use uuid::Uuid;

pub(super) fn is_finished_taker_swap(record: &SwapRecord) -> bool {
    let State::Bob(state) = &record.last_state else {
        return false;
    };

    swap_machine::bob::is_swap_complete(state) && !matches!(state, BobState::SafelyAborted)
}

pub(super) fn paginate_finished_records(
    mut records: Vec<SwapRecord>,
    limit: u32,
    offset: u32,
) -> Result<(Vec<SwapRecord>, Option<u32>), SwapDbError> {
    if limit == 0 {
        return Err(SwapDbError::InvalidData(
            "A past-swap page limit must be positive".to_owned(),
        ));
    }
    let take = limit.checked_add(1).ok_or_else(|| {
        SwapDbError::InvalidData("The past-swap page limit is too large".to_owned())
    })?;
    records.sort_by(|left, right| left.last_order.cmp(&right.last_order));
    let mut finished = records
        .into_iter()
        .rev()
        .filter(is_finished_taker_swap)
        .skip(offset as usize)
        .take(take as usize)
        .collect::<Vec<_>>();
    let has_more = finished.len() > limit as usize;
    if has_more {
        finished.truncate(limit as usize);
    }
    let next_offset = has_more
        .then(|| {
            offset.checked_add(limit).ok_or_else(|| {
                SwapDbError::InvalidData("The past-swap page offset is exhausted".to_owned())
            })
        })
        .transpose()?;

    Ok((finished, next_offset))
}

pub(super) fn past_swap_rows(
    records: Vec<SwapRecord>,
    address_of: impl Fn(Uuid) -> Result<MoneroAddress, SwapDbError>,
    apollo_of: impl Fn(Uuid) -> Result<Option<ApolloProgress>, SwapDbError>,
) -> Vec<PastSwapRow> {
    let mut rows = Vec::new();
    for record in records {
        let swap_id = record.swap_id;
        let finished_at_micros = record.last_order.micros();
        match past_swap_row(record, &address_of, &apollo_of) {
            Ok(swap) => rows.push(PastSwapRow::Readable(swap)),
            Err(error) => {
                let error = error.to_string();
                tracing::warn!(
                    %swap_id,
                    error = %error,
                    "Could not read a past swap"
                );
                rows.push(PastSwapRow::Unreadable(UnreadablePastSwap {
                    swap_id: swap_id.to_string(),
                    finished_at_micros,
                    error,
                }));
            }
        }
    }
    rows
}

fn past_swap_row(
    record: SwapRecord,
    address_of: impl Fn(Uuid) -> Result<MoneroAddress, SwapDbError>,
    apollo_of: impl Fn(Uuid) -> Result<Option<ApolloProgress>, SwapDbError>,
) -> Result<PastSwap, SwapDbError> {
    let State::Bob(last_state) = &record.last_state else {
        return Err(SwapDbError::InvalidData(format!(
            "Past swap {} does not contain a taker state",
            record.swap_id
        )));
    };
    let BobHistory { states, entries } = bob_history(&record.states)?;
    let (btc_amount, xmr_amount) = agreed_amounts(&states).ok_or_else(|| {
        SwapDbError::InvalidData(format!(
            "Completed swap {} has no state containing its agreed amounts",
            record.swap_id
        ))
    })?;
    let apollo = apollo_of(record.swap_id)?;
    let transactions = swap_transactions(&states, last_state, apollo.as_ref())?;

    Ok(PastSwap {
        swap_id: record.swap_id.to_string(),
        btc_amount,
        xmr_amount,
        state_name: last_state.to_string(),
        finished_at_micros: record.last_order.micros(),
        transactions,
        monero_receive_address: address_of(record.swap_id)?.to_string(),
        states: entries,
    })
}

pub(super) struct BobHistory {
    pub(super) states: Vec<BobState>,
    entries: Vec<SwapStateEntry>,
}

pub(super) fn bob_history(records: &[StateRecord]) -> Result<BobHistory, SwapDbError> {
    let mut history = BobHistory {
        states: Vec::new(),
        entries: Vec::new(),
    };
    for record in records {
        let State::Bob(state) = parse_state(&record.blob)? else {
            continue;
        };
        history.entries.push(SwapStateEntry {
            state_name: state.to_string(),
            entered_at_micros: record.order.micros(),
        });
        history.states.push(state);
    }
    Ok(history)
}

#[derive(Clone, Copy)]
pub(super) struct AgreedTerms<'a> {
    pub(super) tx_lock: &'a TxLock,
    pub(super) xmr: swap_core::monero::Amount,
    pub(super) cancel_timelock: CancelTimelock,
    pub(super) punish_timelock: PunishTimelock,
}

pub(super) fn agreed_terms(states: &[BobState]) -> Option<AgreedTerms<'_>> {
    states.iter().find_map(|state| match state {
        BobState::SwapSetupCompleted(setup) => Some(AgreedTerms {
            tx_lock: &setup.tx_lock,
            xmr: setup.xmr,
            cancel_timelock: setup.cancel_timelock,
            punish_timelock: setup.punish_timelock,
        }),
        BobState::BtcLocked { state3, .. } => Some(AgreedTerms {
            tx_lock: &state3.tx_lock,
            xmr: state3.xmr_amount(),
            cancel_timelock: state3.cancel_timelock,
            punish_timelock: state3.punish_timelock,
        }),
        _ => None,
    })
}

fn agreed_amounts(states: &[BobState]) -> Option<(u64, u64)> {
    let terms = agreed_terms(states)?;
    Some((terms.tx_lock.lock_amount().to_sat(), terms.xmr.as_pico()))
}

pub(super) fn wallet_transaction_swaps(
    records: Vec<SwapRecord>,
    address_of: impl Fn(Uuid) -> Result<MoneroAddress, SwapDbError>,
    apollo_of: impl Fn(Uuid) -> Result<Option<ApolloProgress>, SwapDbError>,
) -> Result<HashMap<String, WalletTransactionSwap>, SwapDbError> {
    let mut swaps = HashMap::new();
    for record in records {
        let State::Bob(last_state) = &record.last_state else {
            continue;
        };
        let BobHistory { states, entries } = bob_history(&record.states)?;
        let Some((btc_amount, xmr_amount)) = agreed_amounts(&states) else {
            continue;
        };
        let apollo = apollo_of(record.swap_id)?;
        let transactions = swap_transactions(&states, last_state, apollo.as_ref())?;
        let monero_receive_address = address_of(record.swap_id)?.to_string();
        let finished_at_micros =
            swap_machine::bob::is_swap_complete(last_state).then(|| record.last_order.micros());
        for transaction in transactions.iter().filter(|tx| tx.kind.is_bitcoin()) {
            let swap = WalletTransactionSwap {
                swap_id: record.swap_id.to_string(),
                kind: transaction.kind,
                btc_amount,
                xmr_amount,
                state_name: last_state.to_string(),
                finished_at_micros,
                transactions: transactions.clone(),
                monero_receive_address: monero_receive_address.clone(),
                states: entries.clone(),
            };
            if let Some(other) = swaps.insert(transaction.txid.clone(), swap) {
                return Err(SwapDbError::InvalidData(format!(
                    "Bitcoin transaction {} belongs to swap {} and to swap {}",
                    transaction.txid, other.swap_id, record.swap_id
                )));
            }
        }
    }
    Ok(swaps)
}

fn swap_transaction(kind: SwapTransactionKind, txid: impl ToString) -> SwapTransaction {
    SwapTransaction {
        kind,
        txid: txid.to_string(),
    }
}

fn swap_transactions(
    states: &[BobState],
    last_state: &BobState,
    apollo: Option<&ApolloProgress>,
) -> Result<Vec<SwapTransaction>, SwapDbError> {
    use SwapTransactionKind as Kind;

    let mut transactions = Vec::new();
    if let Some(terms) = agreed_terms(states) {
        transactions.push(swap_transaction(Kind::BitcoinLock, terms.tx_lock.txid()));
    }
    if let Some(ApolloProgress::Published(tx) | ApolloProgress::Confirmed(tx)) = apollo {
        transactions.push(swap_transaction(Kind::BitcoinApollo, tx.compute_txid()));
    }
    if let Some(proof) = states.iter().find_map(|state| match state {
        BobState::XmrLockTransactionSeen {
            lock_transfer_proof,
            ..
        } => Some(lock_transfer_proof),
        BobState::XmrRedeemConstructed { state, .. }
        | BobState::XmrRedeemPublished { state, .. } => Some(&state.lock_transfer_proof),
        _ => None,
    }) {
        transactions.push(swap_transaction(Kind::MoneroLock, &proof.tx_hash.0));
    }
    if let Some(tx) = states.iter().find_map(|state| match state {
        BobState::XmrRedeemConstructed { xmr_redeem_tx, .. }
        | BobState::XmrRedeemPublished { xmr_redeem_tx, .. } => Some(xmr_redeem_tx),
        _ => None,
    }) {
        transactions.push(swap_transaction(Kind::MoneroRedeem, TxHash::from_tx(tx).0));
    }

    let Some((state, published)) = std::iter::once(last_state)
        .chain(states.iter().rev())
        .find_map(published_after_lock)
    else {
        return Ok(transactions);
    };
    for &kind in published {
        let txid = match kind {
            Kind::BitcoinCancel => state
                .construct_tx_cancel()
                .map_err(|error| {
                    SwapDbError::InvalidData(format!(
                        "Failed to rebuild the cancel transaction: {error:#}"
                    ))
                })?
                .txid(),
            Kind::BitcoinRefund => state
                .construct_tx_refund()
                .map_err(|error| {
                    SwapDbError::InvalidData(format!(
                        "Failed to rebuild the refund transaction: {error:#}"
                    ))
                })?
                .txid(),
            Kind::BitcoinPartialRefund => state
                .construct_tx_partial_refund()
                .map_err(|error| {
                    SwapDbError::InvalidData(format!(
                        "Failed to rebuild the partial refund transaction: {error:#}"
                    ))
                })?
                .txid(),
            Kind::BitcoinEarlyRefund => state.construct_tx_early_refund().txid(),
            Kind::BitcoinAmnesty => state
                .construct_tx_amnesty()
                .map_err(|error| {
                    SwapDbError::InvalidData(format!(
                        "Failed to rebuild the amnesty transaction: {error:#}"
                    ))
                })?
                .txid(),
            Kind::BitcoinWithhold => state
                .construct_tx_withhold()
                .map_err(|error| {
                    SwapDbError::InvalidData(format!(
                        "Failed to rebuild the withhold transaction: {error:#}"
                    ))
                })?
                .txid(),
            Kind::BitcoinMercy => state
                .construct_tx_mercy()
                .map_err(|error| {
                    SwapDbError::InvalidData(format!(
                        "Failed to rebuild the mercy transaction: {error:#}"
                    ))
                })?
                .txid(),
            Kind::BitcoinLock | Kind::BitcoinApollo | Kind::MoneroLock | Kind::MoneroRedeem => {
                return Err(SwapDbError::InvalidData(format!(
                    "A {kind:?} transaction is not rebuilt from the cancel state"
                )));
            }
        };
        transactions.push(swap_transaction(kind, txid));
    }

    Ok(transactions)
}

fn published_after_lock(state: &BobState) -> Option<(&State6, &'static [SwapTransactionKind])> {
    use SwapTransactionKind::*;

    Some(match state {
        BobState::BtcCancelPublished(state)
        | BobState::BtcCancelled(state)
        | BobState::BtcPunished { state, .. } => (state, &[BitcoinCancel]),
        BobState::BtcRefundPublished(state) | BobState::BtcRefunded(state) => {
            (state, &[BitcoinCancel, BitcoinRefund])
        }
        BobState::BtcEarlyRefundPublished(state) | BobState::BtcEarlyRefunded(state) => {
            (state, &[BitcoinEarlyRefund])
        }
        BobState::BtcPartialRefundPublished(state)
        | BobState::BtcPartiallyRefunded(state)
        | BobState::WaitingForReclaimTimelockExpiration(state)
        | BobState::ReclaimTimelockExpired(state) => {
            (state, &[BitcoinCancel, BitcoinPartialRefund])
        }
        BobState::BtcReclaimPublished(state) | BobState::BtcReclaimConfirmed(state) => (
            state,
            &[BitcoinCancel, BitcoinPartialRefund, BitcoinAmnesty],
        ),
        BobState::BtcWithholdPublished(state) | BobState::BtcWithheld(state) => (
            state,
            &[BitcoinCancel, BitcoinPartialRefund, BitcoinWithhold],
        ),
        BobState::BtcMercyPublished(state) | BobState::BtcMercyConfirmed(state) => (
            state,
            &[
                BitcoinCancel,
                BitcoinPartialRefund,
                BitcoinWithhold,
                BitcoinMercy,
            ],
        ),
        _ => return None,
    })
}

#[cfg(test)]
mod tests;
