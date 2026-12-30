use super::resumable_entries;
use crate::database::scan::StorageScan;
use moksha_protocol::{
    BlockedResumableSwap, ReadyResumableSwap, ResumableSwap, StorageIssueReason,
    StorageIssueSeverity, StorageKeyClass, StorageWarning, SwapStorageIssue,
};
use uuid::Uuid;

#[wasm_bindgen_test::wasm_bindgen_test]
fn resumable_protocol_keeps_warnings_ready_and_blocked_issues_redacted() {
    let ready_id = Uuid::from_u128(120);
    let blocked_id = Uuid::from_u128(121);
    let warning = SwapStorageIssue {
        swap_id: Some(ready_id),
        key_class: StorageKeyClass::MakerPeer,
        reason: StorageIssueReason::ConcurrentValues,
        severity: StorageIssueSeverity::Warning,
    };
    let blocked = SwapStorageIssue {
        swap_id: Some(blocked_id),
        key_class: StorageKeyClass::StateEntry,
        reason: StorageIssueReason::ConcurrentValues,
        severity: StorageIssueSeverity::Blocked,
    };
    let entries = resumable_entries(StorageScan {
        values: vec![ReadyResumableSwap {
            swap_id: ready_id.to_string(),
            maker_peer_id: "maker".to_owned(),
            btc_amount: 42,
            xmr_amount: 84,
            btc_lock_fee: 2,
            cancel_timelock: 20,
            punish_timelock: 40,
            state_name: "started".to_owned(),
            updated_at: "now".to_owned(),
            warnings: Vec::new(),
        }],
        issues: vec![
            warning.clone(),
            warning,
            blocked.clone(),
            blocked,
            SwapStorageIssue {
                swap_id: None,
                key_class: StorageKeyClass::DocumentKey,
                reason: StorageIssueReason::MalformedKey,
                severity: StorageIssueSeverity::Blocked,
            },
        ],
    })
    .expect("build browser rows");

    assert_eq!(
        entries,
        vec![
            ResumableSwap::Ready(ReadyResumableSwap {
                swap_id: ready_id.to_string(),
                maker_peer_id: "maker".to_owned(),
                btc_amount: 42,
                xmr_amount: 84,
                btc_lock_fee: 2,
                cancel_timelock: 20,
                punish_timelock: 40,
                state_name: "started".to_owned(),
                updated_at: "now".to_owned(),
                warnings: vec![StorageWarning {
                    key_class: StorageKeyClass::MakerPeer,
                    reason: StorageIssueReason::ConcurrentValues,
                }],
            }),
            ResumableSwap::Blocked(BlockedResumableSwap {
                swap_id: None,
                key_class: StorageKeyClass::DocumentKey,
                reason: StorageIssueReason::MalformedKey,
            }),
            ResumableSwap::Blocked(BlockedResumableSwap {
                swap_id: Some(blocked_id.to_string()),
                key_class: StorageKeyClass::StateEntry,
                reason: StorageIssueReason::ConcurrentValues,
            }),
        ]
    );
}
