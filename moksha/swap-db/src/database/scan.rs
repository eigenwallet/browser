use super::apollo::apollo_progress_key;
use super::conflict_policy::{
    observe_membership, observe_stamped, observe_string, resolve_lww, resolve_membership,
    resolve_state_entry, resolve_write_once, PolicyError,
};
use super::StateRecord;
use crate::document_keys::{StateEntryId, SwapDocumentKey, SwapField};
use anyhow::{bail, Result};
use automerge::{AutoCommit, ReadDoc, ROOT};
use libp2p::{Multiaddr, PeerId};
use moksha_protocol::{StorageIssueReason, StorageKeyClass};
use monero_address::MoneroAddress;
use std::collections::BTreeMap;
use std::str::FromStr;
use swap_core::monero::TransferProof;
use swap_db::Swap;
use swap_machine::bob::ApolloProgress;
use uuid::Uuid;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct StorageScan<T> {
    pub(crate) values: Vec<T>,
    pub(crate) issues: Vec<StorageIssue>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct StorageIssue {
    pub(crate) swap_id: Option<Uuid>,
    pub(crate) key_class: StorageKeyClass,
    pub(crate) reason: StorageIssueReason,
    pub(crate) severity: StorageIssueSeverity,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum StorageIssueSeverity {
    Warning,
    Blocked,
}

impl<T> StorageScan<T> {
    pub(super) fn new() -> Self {
        Self {
            values: Vec::new(),
            issues: Vec::new(),
        }
    }
}

impl StorageIssue {
    pub(super) fn blocks(&self, swap_id: Uuid) -> bool {
        self.severity == StorageIssueSeverity::Blocked && self.swap_id == Some(swap_id)
    }
}

pub(super) fn monero_address_scan(document: &AutoCommit) -> Result<StorageScan<MoneroAddress>> {
    let mut scan = StorageScan::new();
    for encoded_key in document.keys(ROOT) {
        let Ok(key) = SwapDocumentKey::decode(&encoded_key) else {
            scan.issues.push(StorageIssue {
                swap_id: None,
                key_class: StorageKeyClass::DocumentKey,
                reason: StorageIssueReason::MalformedKey,
                severity: StorageIssueSeverity::Blocked,
            });
            continue;
        };
        let SwapDocumentKey::SwapField {
            swap_id,
            field: SwapField::MoneroAddress,
        } = &key
        else {
            continue;
        };
        let address = match resolve_write_once(observe_stamped(document, &key)?) {
            Ok(Some(address)) => address,
            Ok(None) => {
                scan.issues.push(StorageIssue {
                    swap_id: Some(*swap_id),
                    key_class: StorageKeyClass::MoneroAddress,
                    reason: StorageIssueReason::InvalidValue,
                    severity: StorageIssueSeverity::Blocked,
                });
                continue;
            }
            Err(error) => {
                scan.issues.push(policy_issue(
                    Some(*swap_id),
                    StorageKeyClass::MoneroAddress,
                    StorageIssueSeverity::Blocked,
                    error,
                ));
                continue;
            }
        };
        let Ok(address) = MoneroAddress::from_str_with_unchecked_network(&address) else {
            scan.issues.push(StorageIssue {
                swap_id: Some(*swap_id),
                key_class: StorageKeyClass::MoneroAddress,
                reason: StorageIssueReason::InvalidValue,
                severity: StorageIssueSeverity::Blocked,
            });
            continue;
        };
        scan.values.push(address);
    }
    Ok(scan)
}

pub(super) fn peer_address_scan(
    document: &AutoCommit,
    peer_filter: Option<&PeerId>,
) -> Result<StorageScan<(PeerId, Multiaddr)>> {
    let mut scan = StorageScan::new();
    for encoded_key in document.keys(ROOT) {
        let Ok(key) = SwapDocumentKey::decode(&encoded_key) else {
            scan.issues.push(StorageIssue {
                swap_id: None,
                key_class: StorageKeyClass::DocumentKey,
                reason: StorageIssueReason::MalformedKey,
                severity: StorageIssueSeverity::Blocked,
            });
            continue;
        };
        let SwapDocumentKey::PeerAddress { peer_id, address } = &key else {
            continue;
        };
        if peer_filter.is_some_and(|filter| filter != peer_id) {
            continue;
        }
        match resolve_membership(observe_membership(document, &key)?) {
            Ok(true) => scan.values.push((*peer_id, address.clone())),
            Ok(false) => scan.issues.push(StorageIssue {
                swap_id: None,
                key_class: StorageKeyClass::PeerAddress,
                reason: StorageIssueReason::InvalidValue,
                severity: StorageIssueSeverity::Warning,
            }),
            Err(error) => scan.issues.push(policy_issue(
                None,
                StorageKeyClass::PeerAddress,
                StorageIssueSeverity::Warning,
                error,
            )),
        }
    }
    Ok(scan)
}

pub(super) fn peer_scan(document: &AutoCommit, swap_id: Uuid) -> Result<StorageScan<PeerId>> {
    let key = SwapDocumentKey::SwapField {
        swap_id,
        field: SwapField::MakerPeer,
    };
    let resolution = match resolve_lww(observe_stamped(document, &key)?) {
        Ok(resolution) => resolution,
        Err(error) => {
            return Ok(StorageScan {
                values: Vec::new(),
                issues: vec![policy_issue(
                    Some(swap_id),
                    StorageKeyClass::MakerPeer,
                    StorageIssueSeverity::Blocked,
                    error,
                )],
            });
        }
    };
    let mut scan = StorageScan::new();
    if resolution.used_concurrent_rule {
        scan.issues.push(StorageIssue {
            swap_id: Some(swap_id),
            key_class: StorageKeyClass::MakerPeer,
            reason: StorageIssueReason::ConcurrentValues,
            severity: StorageIssueSeverity::Warning,
        });
    }
    let Some(peer) = resolution.value else {
        return Ok(scan);
    };
    let Ok(peer) = PeerId::from_str(&peer) else {
        scan.issues.push(StorageIssue {
            swap_id: Some(swap_id),
            key_class: StorageKeyClass::MakerPeer,
            reason: StorageIssueReason::InvalidValue,
            severity: StorageIssueSeverity::Blocked,
        });
        return Ok(scan);
    };
    scan.values.push(peer);
    Ok(scan)
}

pub(super) fn auto_resume_scan(document: &AutoCommit, swap_id: Uuid) -> Result<StorageScan<bool>> {
    let key = SwapDocumentKey::SwapField {
        swap_id,
        field: SwapField::AutoResume,
    };
    let resolution = match resolve_lww(observe_stamped(document, &key)?) {
        Ok(resolution) => resolution,
        Err(error) => {
            return Ok(StorageScan {
                values: Vec::new(),
                issues: vec![policy_issue(
                    Some(swap_id),
                    StorageKeyClass::AutoResume,
                    StorageIssueSeverity::Warning,
                    error,
                )],
            });
        }
    };
    let mut scan = StorageScan::new();
    if resolution.used_concurrent_rule {
        scan.issues.push(StorageIssue {
            swap_id: Some(swap_id),
            key_class: StorageKeyClass::AutoResume,
            reason: StorageIssueReason::ConcurrentValues,
            severity: StorageIssueSeverity::Warning,
        });
    }
    let Some(preference) = resolution.value else {
        return Ok(scan);
    };
    let Ok(preference) = preference.parse() else {
        scan.issues.push(StorageIssue {
            swap_id: Some(swap_id),
            key_class: StorageKeyClass::AutoResume,
            reason: StorageIssueReason::InvalidValue,
            severity: StorageIssueSeverity::Warning,
        });
        return Ok(scan);
    };
    scan.values.push(preference);
    Ok(scan)
}

pub(super) fn swap_safety_issues(
    document: &AutoCommit,
    swap_id: Uuid,
) -> Result<Vec<StorageIssue>> {
    let mut issues = Vec::new();
    let address_key = SwapDocumentKey::SwapField {
        swap_id,
        field: SwapField::MoneroAddress,
    };
    match resolve_write_once(observe_stamped(document, &address_key)?) {
        Ok(Some(address)) => {
            if MoneroAddress::from_str_with_unchecked_network(&address).is_err() {
                issues.push(StorageIssue {
                    swap_id: Some(swap_id),
                    key_class: StorageKeyClass::MoneroAddress,
                    reason: StorageIssueReason::InvalidValue,
                    severity: StorageIssueSeverity::Blocked,
                });
            }
        }
        Ok(None) => {}
        Err(error) => issues.push(policy_issue(
            Some(swap_id),
            StorageKeyClass::MoneroAddress,
            StorageIssueSeverity::Blocked,
            error,
        )),
    }

    let proof_key = SwapDocumentKey::SwapField {
        swap_id,
        field: SwapField::TransferProof,
    };
    match resolve_write_once(observe_stamped(document, &proof_key)?) {
        Ok(Some(proof)) => {
            if serde_json::from_str::<TransferProof>(&proof).is_err() {
                issues.push(StorageIssue {
                    swap_id: Some(swap_id),
                    key_class: StorageKeyClass::TransferProof,
                    reason: StorageIssueReason::InvalidValue,
                    severity: StorageIssueSeverity::Blocked,
                });
            }
        }
        Ok(None) => {}
        Err(error) => issues.push(policy_issue(
            Some(swap_id),
            StorageKeyClass::TransferProof,
            StorageIssueSeverity::Blocked,
            error,
        )),
    }

    let apollo_key = apollo_progress_key(swap_id);
    match resolve_lww(observe_stamped(document, &apollo_key)?) {
        Ok(resolution) => {
            if resolution
                .value
                .is_some_and(|value| serde_json::from_str::<ApolloProgress>(&value).is_err())
            {
                issues.push(StorageIssue {
                    swap_id: Some(swap_id),
                    key_class: StorageKeyClass::ApolloProgress,
                    reason: StorageIssueReason::InvalidValue,
                    severity: StorageIssueSeverity::Warning,
                });
            }
        }
        Err(error) => issues.push(policy_issue(
            Some(swap_id),
            StorageKeyClass::ApolloProgress,
            StorageIssueSeverity::Warning,
            error,
        )),
    }
    issues.extend(auto_resume_scan(document, swap_id)?.issues);
    Ok(issues)
}

pub(super) fn state_records_in(
    document: &AutoCommit,
    swap_id: Uuid,
) -> Result<StorageScan<StateRecord>> {
    let mut scan = StorageScan::new();
    for entry in document.map_range(ROOT, SwapDocumentKey::state_range(swap_id)?) {
        let encoded_key = entry.key.into_owned();
        let Ok(key) = SwapDocumentKey::decode(&encoded_key) else {
            scan.issues.push(StorageIssue {
                swap_id: Some(swap_id),
                key_class: StorageKeyClass::DocumentKey,
                reason: StorageIssueReason::MalformedKey,
                severity: StorageIssueSeverity::Blocked,
            });
            continue;
        };
        let SwapDocumentKey::StateEntry {
            swap_id: candidate,
            entry_id,
        } = &key
        else {
            scan.issues.push(StorageIssue {
                swap_id: Some(swap_id),
                key_class: StorageKeyClass::DocumentKey,
                reason: StorageIssueReason::MalformedKey,
                severity: StorageIssueSeverity::Blocked,
            });
            continue;
        };
        if *candidate != swap_id {
            scan.issues.push(StorageIssue {
                swap_id: Some(swap_id),
                key_class: StorageKeyClass::DocumentKey,
                reason: StorageIssueReason::MalformedKey,
                severity: StorageIssueSeverity::Blocked,
            });
            continue;
        }
        scan_state_entry(document, &key, swap_id, entry_id, &mut scan)?;
    }
    scan.values
        .sort_by(|left, right| left.order.cmp(&right.order));
    Ok(scan)
}

pub(super) fn states_by_swap_in(
    document: &AutoCommit,
) -> Result<StorageScan<(Uuid, Vec<StateRecord>)>> {
    let mut grouped: BTreeMap<Uuid, Vec<StateRecord>> = BTreeMap::new();
    let mut issues = Vec::new();
    for encoded_key in document.keys(ROOT) {
        let Ok(key) = SwapDocumentKey::decode(&encoded_key) else {
            issues.push(StorageIssue {
                swap_id: None,
                key_class: StorageKeyClass::DocumentKey,
                reason: StorageIssueReason::MalformedKey,
                severity: StorageIssueSeverity::Blocked,
            });
            continue;
        };
        let SwapDocumentKey::StateEntry { swap_id, entry_id } = &key else {
            continue;
        };
        let mut entry = StorageScan::new();
        scan_state_entry(document, &key, *swap_id, entry_id, &mut entry)?;
        grouped.entry(*swap_id).or_default().extend(entry.values);
        issues.extend(entry.issues);
    }
    for records in grouped.values_mut() {
        records.sort_by(|left, right| left.order.cmp(&right.order));
    }
    Ok(StorageScan {
        values: grouped.into_iter().collect(),
        issues,
    })
}

fn scan_state_entry(
    document: &AutoCommit,
    key: &SwapDocumentKey,
    swap_id: Uuid,
    entry_id: &StateEntryId,
    scan: &mut StorageScan<StateRecord>,
) -> Result<()> {
    let blob = match resolve_state_entry(observe_string(document, key)?) {
        Ok(Some(blob)) => blob,
        Ok(None) => {
            scan.issues.push(StorageIssue {
                swap_id: Some(swap_id),
                key_class: StorageKeyClass::StateEntry,
                reason: StorageIssueReason::InvalidValue,
                severity: StorageIssueSeverity::Blocked,
            });
            return Ok(());
        }
        Err(error) => {
            scan.issues.push(policy_issue(
                Some(swap_id),
                StorageKeyClass::StateEntry,
                StorageIssueSeverity::Blocked,
                error,
            ));
            return Ok(());
        }
    };
    if serde_json::from_str::<Swap>(&blob).is_err() {
        scan.issues.push(StorageIssue {
            swap_id: Some(swap_id),
            key_class: StorageKeyClass::StateEntry,
            reason: StorageIssueReason::InvalidState,
            severity: StorageIssueSeverity::Blocked,
        });
        return Ok(());
    }
    scan.values.push(StateRecord {
        order: entry_id.order(),
        blob,
    });
    Ok(())
}

pub(super) fn policy_error(field: &str, error: PolicyError) -> anyhow::Error {
    anyhow::anyhow!("The stored {field} violates {:?}", policy_reason(error))
}

fn policy_issue(
    swap_id: Option<Uuid>,
    key_class: StorageKeyClass,
    severity: StorageIssueSeverity,
    error: PolicyError,
) -> StorageIssue {
    StorageIssue {
        swap_id,
        key_class,
        reason: policy_reason(error),
        severity,
    }
}

fn policy_reason(error: PolicyError) -> StorageIssueReason {
    match error {
        PolicyError::Invalid(_) => StorageIssueReason::InvalidValue,
        PolicyError::ConcurrentValues => StorageIssueReason::ConcurrentValues,
        PolicyError::AmbiguousStamp => StorageIssueReason::AmbiguousStamp,
    }
}

pub(super) fn fail_blocked_swap(
    issues: &[StorageIssue],
    swap_id: Uuid,
    context: &str,
) -> Result<()> {
    let Some(issue) = issues.iter().find(|issue| issue.blocks(swap_id)) else {
        return Ok(());
    };
    bail!(
        "{context} for {swap_id}: {:?} has {:?}",
        issue.key_class,
        issue.reason
    )
}

pub(super) fn report_issues(issues: &[StorageIssue]) {
    for issue in issues {
        tracing::warn!(
            swap_id = ?issue.swap_id,
            key_class = ?issue.key_class,
            reason = ?issue.reason,
            severity = ?issue.severity,
            "Browser storage issue"
        );
    }
}

#[cfg(test)]
mod tests;
