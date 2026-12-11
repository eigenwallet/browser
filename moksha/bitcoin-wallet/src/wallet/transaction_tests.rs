use super::*;
use bdk_wallet::bitcoin::hashes::Hash;
use bdk_wallet::bitcoin::{
    absolute, transaction, BlockHash, OutPoint, ScriptBuf, Sequence, Transaction, TxIn, TxOut,
    Txid, WScriptHash, Witness,
};
use bdk_wallet::chain::{BlockId, ConfirmationBlockTime, TxUpdate};
use bdk_wallet::Update;
use moksha_protocol::SwapTransactionKind;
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

fn output(sats: u64, script_pubkey: ScriptBuf) -> TxOut {
    TxOut {
        value: Amount::from_sat(sats),
        script_pubkey,
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn transactions_have_a_direction_a_fee_and_their_swap() {
    let master = Xpriv::new_master(Network::Regtest, &[7; 64]).expect("master key");
    let mut wallet = Wallet::create(
        Bip84(master, KeychainKind::External),
        Bip84(master, KeychainKind::Internal),
    )
    .network(Network::Regtest)
    .create_wallet_no_persist()
    .expect("create the wallet");
    let deposit_address = wallet.reveal_next_address(KeychainKind::External).address;
    let change_address = wallet.reveal_next_address(KeychainKind::Internal).address;
    let lock_script = ScriptBuf::new_p2wsh(&WScriptHash::from_byte_array([2; 32]));

    let deposit = transaction(
        vec![OutPoint::new(Txid::from_byte_array([1; 32]), 0)],
        vec![output(100_000, deposit_address.script_pubkey())],
    );
    let lock = transaction(
        vec![OutPoint::new(deposit.compute_txid(), 0)],
        vec![
            output(60_000, lock_script.clone()),
            output(39_000, change_address.script_pubkey()),
        ],
    );
    let block = BlockId {
        height: 1,
        hash: BlockHash::from_byte_array([3; 32]),
    };
    wallet
        .apply_update(Update {
            chain: Some(wallet.latest_checkpoint().insert(block)),
            ..Default::default()
        })
        .expect("add the block");
    let mut tx_update = TxUpdate::default();
    tx_update.txs = vec![Arc::new(deposit.clone()), Arc::new(lock.clone())];
    tx_update.anchors = [(
        ConfirmationBlockTime {
            block_id: block,
            confirmation_time: 1_700_000_000,
        },
        deposit.compute_txid(),
    )]
    .into();
    tx_update.seen_ats = [(lock.compute_txid(), 1_700_000_600)].into();
    wallet
        .apply_update(Update {
            tx_update,
            ..Default::default()
        })
        .expect("add the transactions");

    let swap = WalletTransactionSwap {
        swap_id: "6c03d324-9666-4747-b8da-5aaea21c6df7".to_owned(),
        kind: SwapTransactionKind::BitcoinLock,
        btc_amount: 60_000,
        xmr_amount: 84,
        state_name: "btc is locked".to_owned(),
        finished_at_micros: None,
        transactions: Vec::new(),
        monero_receive_address: "4address".to_owned(),
        states: Vec::new(),
    };
    let swaps = HashMap::from([(lock.compute_txid().to_string(), swap.clone())]);

    assert_eq!(
        wallet_transactions(&wallet, swaps).expect("list the transactions"),
        vec![
            WalletTransaction {
                txid: lock.compute_txid().to_string(),
                received_sats: 39_000,
                sent_sats: 100_000,
                fee_sats: Some(1_000),
                confirmation: WalletTransactionConfirmation::Unconfirmed {
                    last_seen: Some(1_700_000_600),
                },
                address: Some(
                    Address::from_script(&lock_script, Network::Regtest)
                        .expect("the lock script has an address")
                        .to_string()
                ),
                swap: Some(swap),
            },
            WalletTransaction {
                txid: deposit.compute_txid().to_string(),
                received_sats: 100_000,
                sent_sats: 0,
                fee_sats: None,
                confirmation: WalletTransactionConfirmation::Confirmed {
                    height: 1,
                    time: 1_700_000_000,
                },
                address: Some(deposit_address.to_string()),
                swap: None,
            },
        ]
    );
}
