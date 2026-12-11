use super::*;
use crate::database_contract::assert_database_contract;
use moksha_protocol::StorageKeyClass;

pub(super) async fn temporary_document(
    actor: ActorId,
) -> Result<Document, moksha_store::document::DocumentError> {
    Document::open(
        &format!("document-test-{}", Uuid::new_v4()),
        actor,
        || Ok(()),
    )
    .await
}

async fn assert_automerge_satisfies_the_database_contract() {
    let database = AutomergeDatabase::for_contract_test()
        .await
        .expect("create Automerge database");
    assert_database_contract(&database).await;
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
    let document = temporary_document(ActorId::from([8_u8; 16]))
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
fn the_apollo_txid_comes_from_a_readable_progress_row_that_is_not_abandoned() {
    let swap_id = Uuid::from_u128(115);
    let unreadable = Uuid::from_u128(116);
    let tx = bitcoin::Transaction {
        version: bitcoin::transaction::Version::TWO,
        lock_time: bitcoin::absolute::LockTime::ZERO,
        input: Vec::new(),
        output: Vec::new(),
    };
    let stamp = |micros| WriteStamp::new(micros, ActorId::from([1_u8; 16])).expect("stamp");
    let mut document = AutoCommit::new().with_actor(ActorId::from([1_u8; 16]));

    assert_eq!(
        apollo_txid_in(&document, swap_id).expect("read without a row"),
        None
    );

    let txid = Some(tx.compute_txid());
    for (micros, progress, expected) in [
        (1, ApolloProgress::Constructed(tx.clone()), txid),
        (2, ApolloProgress::Published(tx.clone()), txid),
        (3, ApolloProgress::Confirmed(tx.clone()), txid),
        (4, ApolloProgress::Abandoned(tx.clone()), None),
    ] {
        put_apollo_progress(&mut document, swap_id, stamp(micros), &progress)
            .expect("write the progress row");
        assert_eq!(
            apollo_txid_in(&document, swap_id).expect("read the progress row"),
            expected
        );
    }

    put_stamped_raw(
        &mut document,
        &apollo::apollo_progress_key(unreadable),
        1,
        1,
        "not a progress row",
    );
    assert_eq!(
        apollo_txid_in(&document, unreadable).expect("read the unreadable row"),
        None
    );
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

pub(super) fn put_stamped_raw(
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

pub(super) fn put_membership_raw(document: &mut AutoCommit, key: &SwapDocumentKey) {
    document
        .put(ROOT, key.encode().expect("encode key"), true)
        .expect("put membership");
}

pub(super) fn raw_change(
    actor_byte: u8,
    operation: impl FnOnce(&mut AutoCommit),
) -> Vec<automerge::Change> {
    let mut document = AutoCommit::new().with_actor(ActorId::from([actor_byte; 16]));
    operation(&mut document);
    document.commit();
    document.get_changes(&[])
}

async fn database_from_changes(
    first: &[automerge::Change],
    second: &[automerge::Change],
) -> AutomergeDatabase {
    let document = temporary_document(ActorId::from([99_u8; 16]))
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

pub(super) fn test_peer(last: u8) -> PeerId {
    let mut secret = [last; 32];
    libp2p::identity::Keypair::ed25519_from_bytes(&mut secret)
        .expect("valid Ed25519 secret key")
        .public()
        .to_peer_id()
}

pub(super) const ADDRESS_A: &str = "44Ato7HveWidJYUAVw5QffEcEtSH1DwzSP3FPPkHxNAS4LX9CqgucphTisH978FLHE34YNEx7FcbBfQLQUU8m3NUC4VqsRa";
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
        .change_best_effort(|document| document.put(ROOT, key.encode()?, blob).map_err(Into::into))
        .await
        .expect("put raw state");
}

pub(super) fn raw_state_change(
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

pub(super) fn merge_changes(
    first: &[automerge::Change],
    second: &[automerge::Change],
) -> AutoCommit {
    let mut merged = AutoCommit::new();
    merged
        .apply_changes(first.iter().cloned().chain(second.iter().cloned()))
        .expect("merge states");
    merged
}

pub(super) fn first_state() -> State {
    State::Alice(AliceState::BtcRedeemed)
}

pub(super) fn last_state() -> State {
    State::Alice(AliceState::SafelyAborted)
}

pub(super) fn state_blob(state: State) -> String {
    serde_json::to_string(&Swap::from(state)).expect("serialize state")
}

mod browser_tests {
    use super::*;

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn automerge_satisfies_the_database_contract() {
        moksha_test_storage::install();
        assert_automerge_satisfies_the_database_contract().await;
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn same_millisecond_appends_receive_distinct_orders() {
        moksha_test_storage::install();
        assert_same_millisecond_appends_receive_distinct_orders().await;
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn an_observed_remote_stamp_monotonizes_a_rolled_back_clock() {
        moksha_test_storage::install();
        assert_an_observed_remote_stamp_monotonizes_a_rolled_back_clock().await;
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn state_clock_overflow_is_reported_before_mutation() {
        moksha_test_storage::install();
        assert_state_clock_overflow_is_reported_before_mutation().await;
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn differing_write_once_registers_select_no_candidate() {
        moksha_test_storage::install();
        assert_differing_write_once_registers_select_no_candidate().await;
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn aggregate_reads_quarantine_only_affected_swaps() {
        moksha_test_storage::install();
        assert_aggregate_reads_quarantine_only_affected_swaps().await;
    }
}
