use super::*;
use bdk_wallet::bitcoin::hashes::Hash;
use bdk_wallet::bitcoin::{
    absolute, transaction, Amount, Psbt, ScriptBuf, Sequence, Transaction, TxIn, TxOut, Txid,
    Witness,
};
use bdk_wallet::chain::TxUpdate;
use bdk_wallet::coin_selection::InsufficientFunds;
use bdk_wallet::Update;
use std::sync::Arc;

fn transaction(inputs: Vec<OutPoint>, output: Vec<TxOut>) -> Transaction {
    Transaction {
        version: transaction::Version::TWO,
        lock_time: absolute::LockTime::ZERO,
        input: inputs
            .into_iter()
            .map(|previous_output| TxIn {
                previous_output,
                script_sig: ScriptBuf::new(),
                sequence: Sequence::MAX,
                witness: Witness::new(),
            })
            .collect(),
        output,
    }
}

fn apply(wallet: &mut Wallet, transaction: &Transaction, seen_at: u64) {
    let mut tx_update = TxUpdate::default();
    tx_update.txs = vec![Arc::new(transaction.clone())];
    tx_update.seen_ats = [(transaction.compute_txid(), seen_at)].into();
    wallet
        .apply_update(Update {
            tx_update,
            ..Default::default()
        })
        .expect("add the transaction");
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn an_input_is_spendable_until_a_transaction_spends_it_or_it_is_reserved() {
    let master = Xpriv::new_master(Network::Regtest, &[7; 64]).expect("master key");
    let mut wallet = Wallet::create(
        Bip84(master, KeychainKind::External),
        Bip84(master, KeychainKind::Internal),
    )
    .network(Network::Regtest)
    .create_wallet_no_persist()
    .expect("create the wallet");
    let address = wallet.reveal_next_address(KeychainKind::External).address;
    let deposit = transaction(
        vec![OutPoint::new(Txid::from_byte_array([1; 32]), 0)],
        vec![TxOut {
            value: Amount::from_sat(100_000),
            script_pubkey: address.script_pubkey(),
        }],
    );
    apply(&mut wallet, &deposit, 1_700_000_000);
    let coin = OutPoint::new(deposit.compute_txid(), 0);
    let withdrawal = Psbt::from_unsigned_tx(transaction(vec![coin], Vec::new()))
        .expect("the transaction has no signatures");

    assert!(
        inputs_spendable(&wallet, &HashSet::new(), &withdrawal),
        "an unspent output of the wallet should be spendable"
    );
    assert!(
        !inputs_spendable(&wallet, &HashSet::from([coin]), &withdrawal),
        "a reserved output should not be spendable"
    );

    let other = transaction(vec![coin], Vec::new());
    apply(&mut wallet, &other, 1_700_000_600);

    assert!(
        !inputs_spendable(&wallet, &HashSet::new(), &withdrawal),
        "an output that another transaction spends should not be spendable"
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn a_published_transaction_that_the_wallet_does_not_know_is_recorded_once() {
    let master = Xpriv::new_master(Network::Regtest, &[7; 64]).expect("master key");
    let mut wallet = Wallet::create(
        Bip84(master, KeychainKind::External),
        Bip84(master, KeychainKind::Internal),
    )
    .network(Network::Regtest)
    .create_wallet_no_persist()
    .expect("create the wallet");
    let address = wallet.reveal_next_address(KeychainKind::External).address;
    let deposit = transaction(
        vec![OutPoint::new(Txid::from_byte_array([1; 32]), 0)],
        vec![TxOut {
            value: Amount::from_sat(100_000),
            script_pubkey: address.script_pubkey(),
        }],
    );
    apply(&mut wallet, &deposit, 1_700_000_000);
    let coin = OutPoint::new(deposit.compute_txid(), 0);
    let lock = transaction(vec![coin], Vec::new());
    let next = Psbt::from_unsigned_tx(transaction(vec![coin], Vec::new()))
        .expect("the transaction has no signatures");
    assert!(inputs_spendable(&wallet, &HashSet::new(), &next));

    assert!(
        record_published(&mut wallet, lock.clone(), 1_700_000_600),
        "a transaction that the wallet does not know should be recorded"
    );
    assert!(
        !inputs_spendable(&wallet, &HashSet::new(), &next),
        "the wallet should not give out the coin that the recorded transaction spent"
    );
    assert_eq!(wallet.balance().total(), Amount::ZERO);
    assert!(
        !record_published(&mut wallet, lock.clone(), 1_700_000_900),
        "a transaction that the wallet knows should not be recorded again"
    );

    let foreign = transaction(
        vec![OutPoint::new(Txid::from_byte_array([9; 32]), 0)],
        vec![TxOut {
            value: Amount::from_sat(50_000),
            script_pubkey: ScriptBuf::new_op_return([0; 4]),
        }],
    );
    assert!(
        !record_published(&mut wallet, foreign.clone(), 1_700_001_000),
        "a transaction that is not one of the wallet should not be recorded"
    );
    assert!(!record_published(&mut wallet, foreign, 1_700_001_100));

    let stale = transaction(
        vec![coin],
        vec![TxOut {
            value: Amount::from_sat(90_000),
            script_pubkey: address.script_pubkey(),
        }],
    );
    assert_ne!(stale.compute_txid(), lock.compute_txid());
    assert!(
        !record_published(&mut wallet, stale, 1_700_002_000),
        "a transaction should not replace the one that already spends its coin"
    );
    assert_eq!(wallet.balance().total(), Amount::ZERO);
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn insufficient_funds_are_found_under_the_contexts_of_an_error() {
    let funds = InsufficientFunds {
        needed: Amount::from_sat(2_000_000),
        available: Amount::from_sat(1_500_000),
    };
    let error = anyhow::Error::new(CreateTxError::CoinSelection(funds.clone()))
        .context("Failed to select transaction inputs")
        .context("Failed to build the withdrawal transaction");

    assert_eq!(insufficient_funds(&error), Some(funds));
    assert_eq!(
        insufficient_funds(&anyhow::anyhow!("The Esplora server did not answer")),
        None
    );
}
