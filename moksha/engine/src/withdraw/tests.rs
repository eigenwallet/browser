use super::{insufficient_funds_message, retried};
use anyhow::{anyhow, bail};
use bitcoin::Amount;
use core::cell::Cell;
use core::time::Duration;
use wasm_bindgen_test::wasm_bindgen_test;

const TWO_RETRIES: [Duration; 2] = [Duration::ZERO; 2];

#[wasm_bindgen_test]
async fn a_step_runs_again_until_it_succeeds() {
    let attempts = Cell::new(0);

    let result = retried(
        &TWO_RETRIES,
        || async {
            attempts.set(attempts.get() + 1);
            if attempts.get() < 3 {
                bail!("The Esplora server did not answer");
            }
            Ok(attempts.get())
        },
        |_| false,
    )
    .await;

    assert_eq!(result.expect("the third attempt should succeed"), 3);
}

#[wasm_bindgen_test]
async fn a_step_fails_with_its_last_error_after_the_retries() {
    let attempts = Cell::new(0);

    let result: anyhow::Result<()> = retried(
        &TWO_RETRIES,
        || async {
            attempts.set(attempts.get() + 1);
            Err(anyhow!("attempt {}", attempts.get()))
        },
        |_| false,
    )
    .await;

    assert_eq!(
        result.expect_err("each attempt fails").to_string(),
        "attempt 3"
    );
}

#[wasm_bindgen_test]
async fn a_final_error_stops_the_retries() {
    let attempts = Cell::new(0);

    let result: anyhow::Result<()> = retried(
        &TWO_RETRIES,
        || async {
            attempts.set(attempts.get() + 1);
            Err(anyhow!("The wallet has no coins"))
        },
        |_| true,
    )
    .await;

    result.expect_err("the step fails");
    assert_eq!(attempts.get(), 1, "a final error should not be retried");
}

#[wasm_bindgen_test]
fn insufficient_funds_name_the_amount_and_what_the_wallet_has() {
    let sat = Amount::from_sat;

    assert_eq!(
        insufficient_funds_message(sat(2_000_000), sat(2_000_000), sat(1_500_000)),
        "You specified 0.02 BTC, but the wallet has only 0.015 BTC."
    );
    assert_eq!(
        insufficient_funds_message(sat(1_500_000), sat(1_500_282), sat(1_500_000)),
        "You specified 0.015 BTC and the network fee is 0.00000282 BTC, but the wallet has only 0.015 BTC."
    );
}
