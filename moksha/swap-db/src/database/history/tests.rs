use super::{bob_history, paginate_finished_records, past_swap_rows, wallet_transaction_swaps};
use crate::database::tests::{first_state, state_blob, test_peer, ADDRESS_A};
use crate::database::{parse_monero_address, StateRecord, SwapRecord};
use crate::document_keys::StateOrder;
use automerge::ActorId;
use moksha_protocol::{PastSwapRow, SwapStateEntry, SwapTransaction, SwapTransactionKind};
use swap_core::bitcoin::Txid;
use swap_machine::bob::State3;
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
    let mut with_amounts = finished_test_record(readable, 20);
    with_amounts.states = vec![btc_locked_record(state3, 20)];

    let rows = past_swap_rows(
        vec![finished_test_record(unreadable, 10), with_amounts],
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
fn the_apollo_transaction_belongs_to_its_swap() {
    let swap_id = Uuid::from_u128(122);
    let state3 = swap_machine::bob::apollo_test_support::state3();
    let lock_txid = state3.tx_lock.txid().to_string();
    let apollo_txid: Txid = "bb".repeat(32).parse().expect("valid transaction id");
    let mut record = finished_test_record(swap_id, 20);
    record.states = vec![btc_locked_record(state3, 20)];

    let swaps = wallet_transaction_swaps(
        vec![record],
        |swap_id| parse_monero_address(ADDRESS_A, swap_id),
        |_| Ok(Some(apollo_txid)),
    )
    .expect("match the transactions to their swap");

    let apollo = &swaps[&apollo_txid.to_string()];
    assert_eq!(apollo.swap_id, swap_id.to_string());
    assert_eq!(apollo.maker_peer_id, test_peer(30).to_base58());
    assert_eq!(apollo.kind, SwapTransactionKind::BitcoinApollo);
    assert_eq!(swaps[&lock_txid].kind, SwapTransactionKind::BitcoinLock);
    assert_eq!(swaps.len(), 2);
    assert_eq!(
        apollo.transactions,
        vec![
            SwapTransaction {
                kind: SwapTransactionKind::BitcoinLock,
                txid: lock_txid,
            },
            SwapTransaction {
                kind: SwapTransactionKind::BitcoinApollo,
                txid: apollo_txid.to_string(),
            },
        ]
    );
}

fn btc_locked_record(state3: State3, micros: i64) -> StateRecord {
    StateRecord {
        order: StateOrder::new(micros, ActorId::from([1_u8; 16])).expect("valid order"),
        blob: state_blob(State::Bob(swap_machine::bob::BobState::BtcLocked {
            state3,
            monero_wallet_restore_blockheight: swap_core::monero::BlockHeight { height: 1 },
        })),
    }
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
