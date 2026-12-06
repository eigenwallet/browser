use super::history::{agreed_terms, bob_history};
use super::scan::{blocks, peer_scan, swap_safety_issues, StorageScan};
use super::{format_state_time, parse_state, AutomergeDatabase};
use crate::SwapDbError;
use moksha_protocol::{
    BlockedResumableSwap, ReadyResumableSwap, ResumableSwap, StorageIssueReason,
    StorageIssueSeverity, StorageKeyClass, StorageWarning, SwapStorageIssue,
};
use std::collections::BTreeSet;
use swap_machine::common::State;
use uuid::Uuid;

pub(super) fn resumable_swap_scan(
    database: &AutomergeDatabase,
) -> Result<StorageScan<ReadyResumableSwap>, SwapDbError> {
    let states = database.states_by_swap()?;
    let mut scan = StorageScan {
        values: Vec::new(),
        issues: states.issues,
    };

    for (swap_id, states) in states.values {
        let (peer, safety_issues) = database.read(|document| {
            Ok((
                peer_scan(document, swap_id)?,
                swap_safety_issues(document, swap_id)?,
            ))
        })?;
        let has_peer = !peer.values.is_empty();
        scan.issues.extend(peer.issues);
        scan.issues.extend(safety_issues);
        if !has_peer || scan.issues.iter().any(|issue| blocks(issue, swap_id)) {
            continue;
        }
        let latest = states.last().ok_or_else(|| {
            SwapDbError::InvalidData(format!("No state in database for swap: {swap_id}"))
        })?;
        let latest_state = parse_state(&latest.blob)?;
        let State::Bob(latest_state) = latest_state else {
            continue;
        };
        if !swap_machine::bob::is_resumable(&latest_state) {
            continue;
        }
        let bob_states = bob_history(&states)?.states;
        let Some((terms, btc_lock_fee)) =
            agreed_terms(&bob_states).and_then(|terms| Some((terms, terms.tx_lock.fee().ok()?)))
        else {
            scan.issues.push(SwapStorageIssue {
                swap_id: Some(swap_id),
                key_class: StorageKeyClass::StateEntry,
                reason: StorageIssueReason::InvalidState,
                severity: StorageIssueSeverity::Blocked,
            });
            continue;
        };
        scan.values.push(ReadyResumableSwap {
            swap_id: swap_id.to_string(),
            btc_amount: terms.tx_lock.lock_amount().to_sat(),
            xmr_amount: terms.xmr.as_pico(),
            btc_lock_fee: btc_lock_fee.to_sat(),
            cancel_timelock: u32::from(terms.cancel_timelock),
            punish_timelock: u32::from(terms.punish_timelock),
            state_name: latest_state.to_string(),
            updated_at: format_state_time(latest.order.micros()),
            warnings: Vec::new(),
        });
    }

    Ok(scan)
}

pub(super) fn resumable_entries(
    scan: StorageScan<ReadyResumableSwap>,
) -> Result<Vec<ResumableSwap>, SwapDbError> {
    let mut entries = Vec::new();
    for mut ready in scan.values {
        let swap_id = Uuid::parse_str(&ready.swap_id).map_err(|_| {
            SwapDbError::InvalidData(
                "A resumable row contains an invalid internal swap id".to_owned(),
            )
        })?;
        let warnings = scan
            .issues
            .iter()
            .filter(|issue| {
                issue.severity == StorageIssueSeverity::Warning && issue.swap_id == Some(swap_id)
            })
            .map(|issue| (issue.key_class, issue.reason))
            .collect::<BTreeSet<_>>();
        ready.warnings = warnings
            .into_iter()
            .map(|(key_class, reason)| StorageWarning { key_class, reason })
            .collect();
        entries.push(ResumableSwap::Ready(ready));
    }

    let blocked = scan
        .issues
        .into_iter()
        .filter(|issue| issue.severity == StorageIssueSeverity::Blocked)
        .map(|issue| (issue.swap_id, issue.key_class, issue.reason))
        .collect::<BTreeSet<_>>();
    entries.extend(blocked.into_iter().map(|(swap_id, key_class, reason)| {
        ResumableSwap::Blocked(BlockedResumableSwap {
            swap_id: swap_id.map(|swap_id| swap_id.to_string()),
            key_class,
            reason,
        })
    }));
    Ok(entries)
}

#[cfg(test)]
mod tests;
