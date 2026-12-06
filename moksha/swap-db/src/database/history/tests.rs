use super::{bob_history, paginate_finished_records, past_swap_rows, wallet_transaction_swaps};
use crate::database::tests::{first_state, state_blob, test_peer, ADDRESS_A};
use crate::database::{parse_monero_address, StateRecord, SwapRecord};
use crate::database_contract::apollo_transaction;
use crate::document_keys::StateOrder;
use automerge::ActorId;
use moksha_protocol::{PastSwapRow, SwapStateEntry, SwapTransaction, SwapTransactionKind};
use swap_machine::bob::ApolloProgress;
use swap_machine::common::State;
use uuid::Uuid;

#[wasm_bindgen_test::wasm_bindgen_test]
fn swap_history_lists_each_taker_state_with_its_stored_time() {
    let record = |micros, state| StateRecord {
        order: StateOrder::new(micros, ActorId::from([1_u8; 16])).expect("valid order"),
        blob: state_blob(state),
    };
    let records = [
        record(10, State::Bob(swap_machine::bob::BobState::SafelyAborted)),
        record(20, first_state()),
    ];

    let history = bob_history(&records).expect("read the history");

    assert_eq!(
        history.states,
        vec![swap_machine::bob::BobState::SafelyAborted]
    );
    assert_eq!(
        history.entries,
        vec![SwapStateEntry {
            state_name: "safely aborted".to_owned(),
            entered_at_micros: 10,
        }]
    );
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

#[wasm_bindgen_test::wasm_bindgen_test]
fn one_unreadable_swap_keeps_the_other_rows_of_the_page() {
    let unreadable = Uuid::from_u128(120);
    let readable = Uuid::from_u128(121);
    let state3 = swap_machine::bob::apollo_test_support::state3();
    let btc_amount = state3.tx_lock.lock_amount().to_sat();
    let xmr_amount = state3.xmr_amount().as_pico();

    let rows = past_swap_rows(
        vec![
            finished_test_record(unreadable, 10),
            locked_test_record(readable, 20),
        ],
        |swap_id| parse_monero_address(ADDRESS_A, swap_id),
        |_| Ok(None),
    );

    let [PastSwapRow::Unreadable(failed), PastSwapRow::Readable(swap)] = rows.as_slice() else {
        panic!("one unreadable row, then one readable row, but got {rows:?}");
    };
    assert_eq!(failed.swap_id, unreadable.to_string());
    assert_eq!(failed.finished_at_micros, 10);
    assert!(
        failed
            .error
            .contains("has no state containing its agreed amounts"),
        "{}",
        failed.error
    );
    assert_eq!(swap.swap_id, readable.to_string());
    assert_eq!(swap.btc_amount, btc_amount);
    assert_eq!(swap.xmr_amount, xmr_amount);
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn only_a_sent_apollo_transaction_belongs_to_its_swap() {
    use SwapTransactionKind::{BitcoinApollo, BitcoinLock};

    let swap_id = Uuid::from_u128(122);
    let tx = apollo_transaction(122);
    let lock = SwapTransaction {
        kind: BitcoinLock,
        txid: swap_machine::bob::apollo_test_support::state3()
            .tx_lock
            .txid()
            .to_string(),
    };
    let apollo = SwapTransaction {
        kind: BitcoinApollo,
        txid: tx.compute_txid().to_string(),
    };
    let cases = [
        (ApolloProgress::Constructed(tx.clone()), vec![lock.clone()]),
        (
            ApolloProgress::Published(tx.clone()),
            vec![lock.clone(), apollo.clone()],
        ),
        (
            ApolloProgress::Confirmed(tx.clone()),
            vec![lock.clone(), apollo.clone()],
        ),
        (ApolloProgress::Abandoned(tx.clone()), vec![lock.clone()]),
    ];

    for (progress, expected) in cases {
        let swaps = wallet_transaction_swaps(
            vec![locked_test_record(swap_id, 10)],
            |swap_id| parse_monero_address(ADDRESS_A, swap_id),
            |_| Ok(Some(progress.clone())),
        )
        .expect("read the wallet transaction swaps");

        let mut found = swaps
            .iter()
            .map(|(txid, swap)| {
                assert_eq!(swap.transactions, expected, "{progress:?}");
                SwapTransaction {
                    kind: swap.kind,
                    txid: txid.clone(),
                }
            })
            .collect::<Vec<_>>();
        found.sort_by_key(|transaction| transaction.kind != BitcoinLock);
        assert_eq!(found, expected, "{progress:?}");
    }
}

fn locked_test_record(swap_id: Uuid, micros: i64) -> SwapRecord {
    let mut record = finished_test_record(swap_id, micros);
    record.states = vec![StateRecord {
        order: StateOrder::new(micros, ActorId::from([1_u8; 16])).expect("valid order"),
        blob: state_blob(State::Bob(swap_machine::bob::BobState::BtcLocked {
            state3: swap_machine::bob::apollo_test_support::state3(),
            monero_wallet_restore_blockheight: swap_core::monero::BlockHeight { height: 1 },
        })),
    }];
    record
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
