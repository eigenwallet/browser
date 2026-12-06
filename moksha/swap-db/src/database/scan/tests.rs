use super::{auto_resume_scan, peer_address_scan, peer_scan, state_records_in};
use crate::database::tests::{
    first_state, last_state, merge_changes, put_membership_raw, put_stamped_raw, raw_change,
    raw_state_change, state_blob, test_peer,
};
use crate::document_keys::{SwapDocumentKey, SwapField};
use automerge::AutoCommit;
use libp2p::Multiaddr;
use moksha_protocol::{
    StorageIssueReason, StorageIssueSeverity, StorageKeyClass, SwapStorageIssue,
};
use uuid::Uuid;

#[wasm_bindgen_test::wasm_bindgen_test]
fn state_union_and_current_order_converge_in_both_merge_orders() {
    let swap_id = Uuid::from_u128(104);
    let left_blob = state_blob(first_state());
    let right_blob = state_blob(last_state());
    let left = raw_state_change(swap_id, 42, 1, &left_blob);
    let right = raw_state_change(swap_id, 42, 2, &right_blob);

    let left_then_right = merge_changes(&left, &right);
    let right_then_left = merge_changes(&right, &left);
    let first = state_records_in(&left_then_right, swap_id).expect("read first merge");
    let second = state_records_in(&right_then_left, swap_id).expect("read second merge");

    assert_eq!(first.values.len(), 2);
    assert_eq!(second.values.len(), 2);
    assert_eq!(first.values.last().expect("current state").blob, right_blob);
    assert_eq!(
        second.values.last().expect("current state").blob,
        right_blob
    );
    assert_eq!(
        first.values.last().expect("current order").order,
        second.values[1].order
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn lww_fields_converge_in_both_merge_orders_and_report_concurrent_use() {
    type Scan = fn(&AutoCommit, Uuid) -> (Vec<String>, Vec<SwapStorageIssue>);
    let swap_id = Uuid::from_u128(105);
    let left_peer = test_peer(31).to_string();
    let right_peer = test_peer(32).to_string();
    let cases: [(SwapField, StorageKeyClass, &str, &str, Scan); 2] = [
        (
            SwapField::MakerPeer,
            StorageKeyClass::MakerPeer,
            &left_peer,
            &right_peer,
            |document, swap_id| {
                let scan = peer_scan(document, swap_id).expect("resolve maker");
                (
                    scan.values.iter().map(ToString::to_string).collect(),
                    scan.issues,
                )
            },
        ),
        (
            SwapField::AutoResume,
            StorageKeyClass::AutoResume,
            "true",
            "false",
            |document, swap_id| {
                let scan = auto_resume_scan(document, swap_id).expect("resolve preference");
                (
                    scan.values.iter().map(ToString::to_string).collect(),
                    scan.issues,
                )
            },
        ),
    ];
    for (field, key_class, left_value, right_value, scan) in cases {
        let key = SwapDocumentKey::SwapField { swap_id, field };
        let left = raw_change(1, |document| {
            put_stamped_raw(document, &key, 42, 1, left_value)
        });
        let right = raw_change(2, |document| {
            put_stamped_raw(document, &key, 42, 2, right_value)
        });

        for merged in [merge_changes(&left, &right), merge_changes(&right, &left)] {
            let (values, issues) = scan(&merged, swap_id);
            assert_eq!(values, vec![right_value.to_owned()], "{field:?}");
            assert_eq!(
                issues,
                vec![SwapStorageIssue {
                    swap_id: Some(swap_id),
                    key_class,
                    reason: StorageIssueReason::ConcurrentValues,
                    severity: StorageIssueSeverity::Warning,
                }],
                "{field:?}"
            );
        }
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn peer_address_membership_converges_by_union() {
    let peer_id = test_peer(33);
    let left_address: Multiaddr = "/ip4/127.0.0.1/tcp/9002".parse().expect("address");
    let right_address: Multiaddr = "/ip4/127.0.0.1/tcp/9001".parse().expect("address");
    let left_key = SwapDocumentKey::PeerAddress {
        peer_id,
        address: left_address.clone(),
    };
    let right_key = SwapDocumentKey::PeerAddress {
        peer_id,
        address: right_address.clone(),
    };
    let left = raw_change(1, |document| put_membership_raw(document, &left_key));
    let right = raw_change(2, |document| put_membership_raw(document, &right_key));

    for merged in [merge_changes(&left, &right), merge_changes(&right, &left)] {
        let scan = peer_address_scan(&merged, Some(&peer_id)).expect("scan addresses");
        assert!(scan.issues.is_empty());
        let mut addresses = scan
            .values
            .into_iter()
            .map(|(_, address)| address)
            .collect::<Vec<_>>();
        addresses.sort_by_key(ToString::to_string);
        assert_eq!(addresses, vec![right_address.clone(), left_address.clone()]);
    }
}
