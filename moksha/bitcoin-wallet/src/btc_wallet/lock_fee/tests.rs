use super::largest_lock;
use anyhow::Result;
use bdk_wallet::bitcoin::{Amount, FeeRate, Weight};
use bitcoin_wallet::estimate_fee;

const SMALLEST: u64 = 547;

fn lock_fee(sat_per_vb: u32) -> impl Fn(u64) -> Result<u64> {
    move |lock| {
        let fee = estimate_fee(
            Weight::from_vb_unchecked(100),
            Some(Amount::from_sat(lock)),
            FeeRate::from_sat_per_vb_u32(sat_per_vb),
            FeeRate::BROADCAST_MIN,
        )?;
        Ok(fee.to_sat())
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn subtracts_a_fee_that_does_not_depend_on_the_amount() {
    let lock = largest_lock(50_000, SMALLEST, |_| Ok(1_234)).unwrap();
    assert_eq!(lock, 48_766);
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn prices_the_share_cap_at_the_lock() {
    let fee = lock_fee(400);
    assert_eq!(fee(1_000).unwrap(), 200);
    assert_eq!(largest_lock(1_200, SMALLEST, &fee).unwrap(), 1_000);
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn pays_at_least_the_minimum_fee() {
    assert_eq!(largest_lock(3_000, SMALLEST, lock_fee(1)).unwrap(), 2_000);
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn refuses_a_total_without_a_lock() {
    assert!(largest_lock(1_500, SMALLEST, lock_fee(1)).is_err());
    assert!(largest_lock(500, SMALLEST, lock_fee(1)).is_err());
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn finds_the_lock_above_the_fall_to_the_absolute_cap() {
    let fee = lock_fee(1_500);
    assert_eq!(largest_lock(800_000, SMALLEST, &fee).unwrap(), 666_666);
    assert_eq!(largest_lock(1_000_000, SMALLEST, &fee).unwrap(), 900_000);
}

fn small_rule(wanted: u64) -> impl Fn(u64) -> Result<u64> {
    move |lock| {
        let share = lock.div_ceil(5);
        Ok(if wanted > share {
            share
        } else {
            wanted.clamp(100, 1_000)
        })
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn finds_the_largest_lock_that_fits() {
    for wanted in [50, 500, 1_500] {
        let fee = small_rule(wanted);
        for budget in (SMALLEST..12_000).step_by(37) {
            let expected = (SMALLEST..=budget)
                .rev()
                .find(|lock| lock + fee(*lock).unwrap() <= budget);
            let found = largest_lock(budget, SMALLEST, &fee).ok();
            assert_eq!(found, expected, "wanted {wanted}, budget {budget}");
        }
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn leaves_the_rest_of_the_total_in_the_fee() {
    let fee = lock_fee(400);
    for budget in [1_200, 5_001, 77_777, 250_000, 1_234_567] {
        let lock = largest_lock(budget, SMALLEST, &fee).unwrap();
        assert!(lock + fee(lock).unwrap() <= budget);
    }
}
