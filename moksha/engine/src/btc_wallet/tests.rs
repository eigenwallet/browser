use bdk_wallet::bitcoin::{Amount, FeeRate};
use swap_core::bitcoin::TxLock;

#[wasm_bindgen_test::wasm_bindgen_test]
fn subtracting_the_entered_amount_fee_never_spends_more_than_entered() {
    for entered_sats in [4_000, 100_000_000] {
        let entered = Amount::from_sat(entered_sats);
        let entered_fee = bitcoin_wallet::estimate_fee(
            TxLock::weight(),
            Some(entered),
            FeeRate::BROADCAST_MIN,
            FeeRate::BROADCAST_MIN,
        )
        .expect("the entered amount should have a fee");
        let lock = entered
            .checked_sub(entered_fee)
            .expect("the fee policy should leave a lock amount");
        let spending_fee = bitcoin_wallet::estimate_fee(
            TxLock::weight(),
            Some(lock),
            FeeRate::BROADCAST_MIN,
            FeeRate::BROADCAST_MIN,
        )
        .expect("the lock amount should have a fee");

        assert!(lock + spending_fee <= entered);
    }
}
