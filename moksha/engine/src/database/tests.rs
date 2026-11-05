use super::*;
use crate::database_contract::{assert_database_contract, InsertOnceExpectation};
use automerge::{ScalarValue, Value};
async fn assert_automerge_satisfies_the_database_contract() {
    let database = AutomergeDatabase::for_contract_test()
        .await
        .expect("create Automerge database");
    assert_database_contract(&database, InsertOnceExpectation::Rejects).await;
}

async fn assert_same_millisecond_appends_receive_distinct_orders() {
    let database = AutomergeDatabase::for_contract_test()
        .await
        .expect("create database");
    let swap_id = Uuid::from_u128(100);
    let micros = 1_786_207_822_978_000;
    database
        .insert_state_at(swap_id, first_state(), micros)
        .await
        .expect("insert first state");
    database
        .insert_state_at(swap_id, last_state(), micros)
        .await
        .expect("insert second state");

    let records = database.state_records(swap_id).expect("read states");
    assert_eq!(records[0].order.micros(), micros);
    assert_eq!(records[1].order.micros(), micros + 1);
}

async fn assert_an_observed_remote_stamp_monotonizes_a_rolled_back_clock() {
    let database = AutomergeDatabase::for_contract_test()
        .await
        .expect("create database");
    let swap_id = Uuid::from_u128(101);
    let remote = state_blob(first_state());
    put_raw_state(
        &database.document,
        swap_id,
        100,
        ActorId::from([9_u8; 16]),
        &remote,
    )
    .await;
    database
        .state_records(swap_id)
        .expect("observe remote state");
    database
        .insert_state_at(swap_id, first_state(), 1)
        .await
        .expect("append after clock rollback");

    let records = database.state_records(swap_id).expect("read states");
    assert_eq!(records[1].order.micros(), 101);
}

async fn assert_state_clock_overflow_is_reported_before_mutation() {
    let document = Document::temporary(ActorId::from([8_u8; 16]))
        .await
        .expect("open document");
    let swap_id = Uuid::from_u128(102);
    let last = state_blob(last_state());
    put_raw_state(
        &document,
        swap_id,
        i64::MAX,
        ActorId::from([9_u8; 16]),
        &last,
    )
    .await;
    let database = AutomergeDatabase::new(document).expect("open database");

    assert!(database
        .insert_state_at(swap_id, first_state(), 1)
        .await
        .is_err());
    assert_eq!(
        database
            .state_records(swap_id)
            .expect("read last state")
            .len(),
        1
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn past_swap_transactions_omit_what_the_states_do_not_contain() {
    let last = swap_machine::bob::BobState::XmrRedeemed {
        tx_lock_id: bitcoin::Txid::from_raw_hash(bitcoin::hashes::Hash::from_byte_array([7; 32])),
    };
    let transactions =
        swap_transactions(std::slice::from_ref(&last), &last).expect("read transactions");
    assert_eq!(transactions, Vec::new());
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn actor_bytes_break_equal_timestamp_ties() {
    let left = StateOrder::new(42, ActorId::from([1_u8; 16])).expect("left order");
    let right = StateOrder::new(42, ActorId::from([2_u8; 16])).expect("right order");

    assert!(left < right);
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn past_swap_boundary_is_complete_and_never_resumable() {
    let terminal = swap_machine::bob::BobState::XmrRedeemed {
        tx_lock_id: "0000000000000000000000000000000000000000000000000000000000000000"
            .parse()
            .expect("valid transaction id"),
    };
    let record = SwapRecord {
        order: StateOrder::new(1, ActorId::from([1_u8; 16])).expect("valid first order"),
        last_order: StateOrder::new(2, ActorId::from([1_u8; 16])).expect("valid last order"),
        peer_id: test_peer(30),
        swap_id: Uuid::from_u128(115),
        states: Vec::new(),
        first_state: State::Bob(swap_machine::bob::BobState::SafelyAborted),
        last_state: State::Bob(terminal.clone()),
    };

    assert!(is_finished_taker_swap(&record));
    assert!(!swap_machine::bob::is_resumable(&terminal));

    let safely_aborted = SwapRecord {
        last_state: State::Bob(swap_machine::bob::BobState::SafelyAborted),
        ..record
    };
    assert!(!is_finished_taker_swap(&safely_aborted));
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn past_swap_pages_reach_the_oldest_completed_record() {
    let oldest = Uuid::from_u128(116);
    let middle = Uuid::from_u128(117);
    let newest = Uuid::from_u128(118);
    let mut omitted = finished_test_record(Uuid::from_u128(119), 40);
    omitted.last_state = State::Bob(swap_machine::bob::BobState::SafelyAborted);
    let records = vec![
        finished_test_record(oldest, 10),
        finished_test_record(middle, 20),
        finished_test_record(newest, 30),
        omitted,
    ];

    let (first, next) = paginate_finished_records(records, 2, 0).expect("read newest page");
    assert_eq!(
        first
            .iter()
            .map(|record| record.swap_id)
            .collect::<Vec<_>>(),
        vec![newest, middle]
    );
    assert_eq!(next, Some(2));

    let (last, next) = paginate_finished_records(
        vec![
            finished_test_record(oldest, 10),
            finished_test_record(middle, 20),
            finished_test_record(newest, 30),
        ],
        2,
        next.expect("older page offset"),
    )
    .expect("read oldest page");
    assert_eq!(
        last.iter().map(|record| record.swap_id).collect::<Vec<_>>(),
        vec![oldest]
    );
    assert_eq!(next, None);
}

fn finished_test_record(swap_id: Uuid, micros: i64) -> SwapRecord {
    SwapRecord {
        order: StateOrder::new(micros - 1, ActorId::from([1_u8; 16])).expect("valid first order"),
        last_order: StateOrder::new(micros, ActorId::from([1_u8; 16])).expect("valid last order"),
        peer_id: test_peer(30),
        swap_id,
        states: Vec::new(),
        first_state: State::Bob(swap_machine::bob::BobState::SafelyAborted),
        last_state: State::Bob(swap_machine::bob::BobState::XmrRedeemed {
            tx_lock_id: "0000000000000000000000000000000000000000000000000000000000000000"
                .parse()
                .expect("valid transaction id"),
        }),
    }
}

async fn assert_a_state_entry_is_one_opaque_json_scalar() {
    let database = AutomergeDatabase::for_contract_test()
        .await
        .expect("create database");
    let swap_id = Uuid::from_u128(103);
    let state = first_state();
    let expected =
        serde_json::to_string(&Swap::from(state.clone())).expect("serialize expected state");
    database
        .insert_state_at(swap_id, state, 42)
        .await
        .expect("insert state");
    let key = SwapDocumentKey::StateEntry {
        swap_id,
        entry_id: StateEntryId::new(42, database.actor.clone()).expect("entry id"),
    };

    database
        .document
        .read(|document| {
            let candidates = document.get_all(ROOT, &key.encode()?)?;
            assert_eq!(candidates.len(), 1);
            let (Value::Scalar(value), _) = &candidates[0] else {
                panic!("state is an Automerge container");
            };
            let ScalarValue::Str(value) = value.as_ref() else {
                panic!("state is not an Automerge string");
            };
            assert_eq!(value.as_str(), expected);
            Ok(())
        })
        .expect("inspect state shape");
}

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
fn maker_lww_converges_in_both_merge_orders_and_reports_use() {
    let swap_id = Uuid::from_u128(105);
    let key = SwapDocumentKey::SwapField {
        swap_id,
        field: SwapField::MakerPeer,
    };
    let left_peer = test_peer(31).to_string();
    let right_peer = test_peer(32);
    let right_peer_text = right_peer.to_string();
    let left = raw_change(1, |document| {
        put_stamped_raw(document, &key, 42, 1, &left_peer)
    });
    let right = raw_change(2, |document| {
        put_stamped_raw(document, &key, 42, 2, &right_peer_text)
    });

    for merged in [merge_changes(&left, &right), merge_changes(&right, &left)] {
        let scan = peer_scan(&merged, swap_id).expect("resolve maker");
        assert_eq!(scan.values, vec![right_peer]);
        assert_eq!(
            scan.issues,
            vec![StorageIssue {
                swap_id: Some(swap_id),
                key_class: StorageKeyClass::MakerPeer,
                reason: StorageIssueReason::ConcurrentValues,
                severity: StorageIssueSeverity::Warning,
            }]
        );
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn auto_resume_lww_converges_in_both_merge_orders_and_reports_use() {
    let swap_id = Uuid::from_u128(106);
    let key = SwapDocumentKey::SwapField {
        swap_id,
        field: SwapField::AutoResume,
    };
    let left = raw_change(1, |document| put_stamped_raw(document, &key, 42, 1, "true"));
    let right = raw_change(2, |document| {
        put_stamped_raw(document, &key, 42, 2, "false")
    });

    for merged in [merge_changes(&left, &right), merge_changes(&right, &left)] {
        let scan = auto_resume_scan(&merged, swap_id).expect("resolve preference");
        assert_eq!(scan.values, vec![false]);
        assert_eq!(
            scan.issues,
            vec![StorageIssue {
                swap_id: Some(swap_id),
                key_class: StorageKeyClass::AutoResume,
                reason: StorageIssueReason::ConcurrentValues,
                severity: StorageIssueSeverity::Warning,
            }]
        );
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn cancel_opt_out_survives_reload_and_is_not_auto_resumed_on_startup() {
    let disabled = Uuid::from_u128(107);
    let enabled_by_default = Uuid::from_u128(108);
    let actor = ActorId::from([7_u8; 16]);
    let stamp = WriteStamp::new(42, actor.clone()).expect("create preference stamp");
    let mut document = AutoCommit::new().with_actor(actor);
    put_auto_resume(&mut document, disabled, stamp, false).expect("persist cancellation opt-out");
    let bytes = document.save();
    let reloaded = AutoCommit::load(&bytes).expect("reload the swap document");

    assert_eq!(
        auto_resume_candidates_in(&reloaded, vec![disabled, enabled_by_default])
            .expect("select startup auto-resume candidates"),
        vec![enabled_by_default]
    );
}

async fn assert_auto_resume_defaults_on_and_persists_opt_out() {
    let database = AutomergeDatabase::for_contract_test()
        .await
        .expect("create database");
    let swap_id = Uuid::from_u128(109);

    assert!(database
        .auto_resume(swap_id)
        .expect("read the default preference"));
    database
        .set_auto_resume(swap_id, false)
        .await
        .expect("disable automatic resume");
    assert!(!database
        .auto_resume(swap_id)
        .expect("read the disabled preference"));
}

async fn assert_differing_write_once_registers_select_no_candidate() {
    let swap_id = Uuid::from_u128(110);
    let address_key = SwapDocumentKey::SwapField {
        swap_id,
        field: SwapField::MoneroAddress,
    };
    let proof_key = SwapDocumentKey::SwapField {
        swap_id,
        field: SwapField::TransferProof,
    };
    let left = raw_change(1, |document| {
        put_stamped_raw(document, &address_key, 1, 1, ADDRESS_A);
        put_stamped_raw(document, &proof_key, 1, 1, "sensitive-proof-left");
    });
    let right = raw_change(2, |document| {
        put_stamped_raw(document, &address_key, 1, 2, ADDRESS_B);
        put_stamped_raw(document, &proof_key, 1, 2, "sensitive-proof-right");
    });
    let database = database_from_changes(&left, &right).await;

    let address_error = database
        .get_monero_address_pool(swap_id)
        .await
        .expect_err("reject concurrent payout destinations");
    let proof_error = database
        .get_buffered_transfer_proof(swap_id)
        .await
        .expect_err("reject concurrent proofs");
    let rendered = format!("{address_error:#}\n{proof_error:#}");
    assert!(!rendered.contains(ADDRESS_A), "{rendered}");
    assert!(!rendered.contains(ADDRESS_B), "{rendered}");
    assert!(!rendered.contains("sensitive-proof"), "{rendered}");
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn equal_concurrent_write_once_values_are_idempotent() {
    let swap_id = Uuid::from_u128(109);
    let address_key = SwapDocumentKey::SwapField {
        swap_id,
        field: SwapField::MoneroAddress,
    };
    let proof_key = SwapDocumentKey::SwapField {
        swap_id,
        field: SwapField::TransferProof,
    };
    let left = raw_change(1, |document| {
        put_stamped_raw(document, &address_key, 1, 1, ADDRESS_A);
        put_stamped_raw(document, &proof_key, 1, 1, "identical-proof");
    });
    let right = raw_change(2, |document| {
        put_stamped_raw(document, &address_key, 2, 2, ADDRESS_A);
        put_stamped_raw(document, &proof_key, 2, 2, "identical-proof");
    });

    for merged in [merge_changes(&left, &right), merge_changes(&right, &left)] {
        assert_eq!(
            resolve_write_once(observe_stamped(&merged, &address_key).expect("observe address"))
                .expect("resolve equal addresses"),
            Some(ADDRESS_A.to_owned())
        );
        assert_eq!(
            resolve_write_once(observe_stamped(&merged, &proof_key).expect("observe proof"))
                .expect("resolve equal proofs"),
            Some("identical-proof".to_owned())
        );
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

async fn assert_aggregate_reads_quarantine_only_affected_swaps() {
    let swaps = [
        Uuid::from_u128(110),
        Uuid::from_u128(111),
        Uuid::from_u128(112),
        Uuid::from_u128(113),
        Uuid::from_u128(114),
    ];
    let left = isolation_change(1, true, swaps);
    let right = isolation_change(2, false, swaps);

    for database in [
        database_from_changes(&left, &right).await,
        database_from_changes(&right, &left).await,
    ] {
        assert_isolated_aggregates(&database, swaps).await;
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn resumable_protocol_keeps_warnings_ready_and_blocked_issues_redacted() {
    let ready_id = Uuid::from_u128(120);
    let blocked_id = Uuid::from_u128(121);
    let warning = StorageIssue {
        swap_id: Some(ready_id),
        key_class: StorageKeyClass::MakerPeer,
        reason: StorageIssueReason::ConcurrentValues,
        severity: StorageIssueSeverity::Warning,
    };
    let blocked = StorageIssue {
        swap_id: Some(blocked_id),
        key_class: StorageKeyClass::StateEntry,
        reason: StorageIssueReason::ConcurrentValues,
        severity: StorageIssueSeverity::Blocked,
    };
    let entries = resumable_entries(StorageScan {
        values: vec![ReadyResumableSwap {
            swap_id: ready_id.to_string(),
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
            StorageIssue {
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

async fn assert_isolated_aggregates(database: &AutomergeDatabase, swaps: [Uuid; 5]) {
    let scan = database.swap_scan().expect("scan swaps");
    assert_eq!(scan.values.len(), 1);
    assert_eq!(scan.values[0].1, swaps[0]);
    assert!(scan.issues.iter().any(|issue| {
        issue.swap_id == Some(swaps[1])
            && issue.key_class == StorageKeyClass::StateEntry
            && issue.reason == StorageIssueReason::ConcurrentValues
    }));
    assert!(scan.issues.iter().any(|issue| {
        issue.swap_id == Some(swaps[2])
            && issue.key_class == StorageKeyClass::StateEntry
            && issue.reason == StorageIssueReason::InvalidState
    }));
    assert!(scan.issues.iter().any(|issue| {
        issue.swap_id == Some(swaps[3]) && issue.key_class == StorageKeyClass::MoneroAddress
    }));
    assert!(scan.issues.iter().any(|issue| {
        issue.swap_id == Some(swaps[4]) && issue.key_class == StorageKeyClass::TransferProof
    }));
    assert!(scan.issues.iter().any(|issue| {
        issue.swap_id.is_none() && issue.key_class == StorageKeyClass::DocumentKey
    }));

    let all = database.all().await.expect("read healthy swaps");
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].1, swaps[0]);
    let page = database
        .all_paginated(10, 0)
        .await
        .expect("read healthy page");
    assert_eq!(page.len(), 1);
    assert_eq!(page[0].1, swaps[0]);

    assert!(database.get_state(swaps[1]).await.is_err());
    assert!(database.get_state(swaps[2]).await.is_err());
    assert!(database.get_monero_address_pool(swaps[3]).await.is_err());
    assert!(database
        .get_buffered_transfer_proof(swaps[4])
        .await
        .is_err());
}

fn isolation_change(actor_byte: u8, left: bool, swaps: [Uuid; 5]) -> Vec<automerge::Change> {
    let peer = test_peer(34).to_string();
    let valid = state_blob(first_state());
    let divergent = if left {
        state_blob(first_state())
    } else {
        state_blob(last_state())
    };
    raw_change(actor_byte, |document| {
        for swap_id in swaps {
            put_stamped_raw(
                document,
                &SwapDocumentKey::SwapField {
                    swap_id,
                    field: SwapField::MakerPeer,
                },
                1,
                9,
                &peer,
            );
        }
        put_string_raw(document, &state_key(swaps[0]), &valid);
        put_string_raw(document, &state_key(swaps[1]), &divergent);
        put_string_raw(document, &state_key(swaps[2]), "sensitive-invalid-state");
        put_string_raw(document, &state_key(swaps[3]), &valid);
        put_string_raw(document, &state_key(swaps[4]), &valid);
        put_stamped_raw(
            document,
            &SwapDocumentKey::SwapField {
                swap_id: swaps[3],
                field: SwapField::MoneroAddress,
            },
            1,
            actor_byte,
            if left { ADDRESS_A } else { ADDRESS_B },
        );
        put_stamped_raw(
            document,
            &SwapDocumentKey::SwapField {
                swap_id: swaps[4],
                field: SwapField::TransferProof,
            },
            1,
            actor_byte,
            if left {
                "sensitive-proof-left"
            } else {
                "sensitive-proof-right"
            },
        );
        if left {
            document
                .put(ROOT, "malformed-document-key", "sensitive-malformed-value")
                .expect("put malformed key");
        }
    })
}

fn state_key(swap_id: Uuid) -> SwapDocumentKey {
    SwapDocumentKey::StateEntry {
        swap_id,
        entry_id: StateEntryId::new(1, ActorId::from([9_u8; 16])).expect("state entry"),
    }
}

fn put_stamped_raw(
    document: &mut AutoCommit,
    key: &SwapDocumentKey,
    micros: i64,
    actor_byte: u8,
    value: &str,
) {
    let stamp = WriteStamp::new(micros, ActorId::from([actor_byte; 16])).expect("stamp");
    document
        .put(
            ROOT,
            key.encode().expect("encode key"),
            StampedValue::new(stamp, value.to_owned())
                .encode()
                .expect("encode value"),
        )
        .expect("put stamped value");
}

fn put_string_raw(document: &mut AutoCommit, key: &SwapDocumentKey, value: &str) {
    document
        .put(ROOT, key.encode().expect("encode key"), value)
        .expect("put string");
}

fn put_membership_raw(document: &mut AutoCommit, key: &SwapDocumentKey) {
    document
        .put(ROOT, key.encode().expect("encode key"), true)
        .expect("put membership");
}

fn raw_change(actor_byte: u8, operation: impl FnOnce(&mut AutoCommit)) -> Vec<automerge::Change> {
    let mut document = AutoCommit::new().with_actor(ActorId::from([actor_byte; 16]));
    operation(&mut document);
    document.commit();
    document.get_changes(&[])
}

async fn database_from_changes(
    first: &[automerge::Change],
    second: &[automerge::Change],
) -> AutomergeDatabase {
    let document = Document::temporary(ActorId::from([99_u8; 16]))
        .await
        .expect("open merged document");
    for change in first.iter().chain(second) {
        document
            .receive(change.raw_bytes().to_vec())
            .await
            .expect("receive forked change");
    }
    AutomergeDatabase::new(document).expect("open merged database")
}

fn test_peer(last: u8) -> PeerId {
    let mut secret = [last; 32];
    libp2p::identity::Keypair::ed25519_from_bytes(&mut secret)
        .expect("valid Ed25519 secret key")
        .public()
        .to_peer_id()
}

const ADDRESS_A: &str = "44Ato7HveWidJYUAVw5QffEcEtSH1DwzSP3FPPkHxNAS4LX9CqgucphTisH978FLHE34YNEx7FcbBfQLQUU8m3NUC4VqsRa";
const ADDRESS_B: &str = "53gEuGZUhP9JMEBZoGaFNzhwEgiG7hwQdMCqFxiyiTeFPmkbt1mAoNybEUvYBKHcnrSgxnVWgZsTvRBaHBNXPa8tHiCU51a";

async fn put_raw_state(
    document: &Document,
    swap_id: Uuid,
    micros: i64,
    actor: ActorId,
    blob: &str,
) {
    let key = SwapDocumentKey::StateEntry {
        swap_id,
        entry_id: StateEntryId::new(micros, actor).expect("valid entry id"),
    };
    document
        .change(|document| document.put(ROOT, key.encode()?, blob).map_err(Into::into))
        .await
        .expect("put raw state");
}

fn raw_state_change(
    swap_id: Uuid,
    micros: i64,
    actor_byte: u8,
    blob: &str,
) -> Vec<automerge::Change> {
    let actor = ActorId::from([actor_byte; 16]);
    let key = SwapDocumentKey::StateEntry {
        swap_id,
        entry_id: StateEntryId::new(micros, actor.clone()).expect("valid entry id"),
    };
    let mut document = AutoCommit::new().with_actor(actor);
    document
        .put(ROOT, key.encode().expect("encode state key"), blob)
        .expect("put state");
    document.commit();
    document.get_changes(&[])
}

fn merge_changes(first: &[automerge::Change], second: &[automerge::Change]) -> AutoCommit {
    let mut merged = AutoCommit::new();
    merged
        .apply_changes(first.iter().cloned().chain(second.iter().cloned()))
        .expect("merge states");
    merged
}

fn first_state() -> State {
    State::Alice(swap_machine::alice::AliceState::BtcRedeemed)
}

fn last_state() -> State {
    State::Alice(swap_machine::alice::AliceState::SafelyAborted)
}

fn state_blob(state: State) -> String {
    serde_json::to_string(&Swap::from(state)).expect("serialize state")
}

mod browser_tests {
    use super::*;

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn automerge_satisfies_the_database_contract() {
        assert_automerge_satisfies_the_database_contract().await;
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn same_millisecond_appends_receive_distinct_orders() {
        assert_same_millisecond_appends_receive_distinct_orders().await;
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn an_observed_remote_stamp_monotonizes_a_rolled_back_clock() {
        assert_an_observed_remote_stamp_monotonizes_a_rolled_back_clock().await;
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn state_clock_overflow_is_reported_before_mutation() {
        assert_state_clock_overflow_is_reported_before_mutation().await;
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn a_state_entry_is_one_opaque_json_scalar() {
        assert_a_state_entry_is_one_opaque_json_scalar().await;
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn differing_write_once_registers_select_no_candidate() {
        assert_differing_write_once_registers_select_no_candidate().await;
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn auto_resume_defaults_on_and_persists_opt_out() {
        assert_auto_resume_defaults_on_and_persists_opt_out().await;
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn aggregate_reads_quarantine_only_affected_swaps() {
        assert_aggregate_reads_quarantine_only_affected_swaps().await;
    }
}
