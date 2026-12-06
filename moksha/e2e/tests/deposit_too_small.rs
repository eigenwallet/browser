#![recursion_limit = "256"]

use anyhow::ensure;
use moksha_e2e::steps::FailureShown;
use moksha_e2e::{Run, steps};
use rust_decimal::Decimal;
use serde_json::json;
use std::time::Duration;
use swap_env::config::RefundPolicy;
use swap_env::env;

const SWAP_AMOUNT: bitcoin::Amount = bitcoin::Amount::from_sat(10_000);

const MAKER_PATIENCE: Duration = Duration::from_secs(15);

const DETAILS: Duration = Duration::from_secs(10);

#[tokio::test]
async fn deposit_too_small() {
    let refund_policy = RefundPolicy {
        anti_spam_deposit_ratio: Decimal::new(5, 2),
        always_withhold_deposit: false,
    };

    swap_test_harness::setup_test(
        env::Regtest,
        None,
        Some(refund_policy),
        |mut ctx| async move {
            let run = Run::start(
                "deposit_too_small",
                &ctx.maker_websocket_multiaddr(),
                &ctx.esplora_url(),
                &ctx.monerod_url(),
            )
            .await?;
            let (firefox, tabs) = (&run.firefox, &run.tabs);
            steps::create_wallet(firefox, tabs).await?;

            let funding = ctx.btc_amount();
            run.deposit(&ctx, SWAP_AMOUNT, funding).await?;

            let shown = steps::setup_failure(firefox, tabs, FailureShown::InPrompt).await?;
            ensure!(
                shown.contains("The maker cannot swap this amount"),
                "The wallet shows {shown:?}, which does not say that the maker refused the amount"
            );
            let details = firefox
                .wait_until(
                    "the details of the failure",
                    DETAILS,
                    "const details = document.querySelector(
                         '[data-testid=\"swap-setup-failure-dialog\"] details');
                     if (!details) return false;
                     details.open = true;
                     return details.innerText.trim() || false;",
                    json!([]),
                )
                .await?;
            ensure!(
                details.as_str().is_some_and(|details| details.contains("Anti-spam deposit")
                    && details.contains("minimum required")),
                "The details of the failure say {details}, which is not the anti-spam deposit rejection"
            );

            ensure!(
                tokio::time::timeout(MAKER_PATIENCE, ctx.alice_next_swap())
                    .await
                    .is_err(),
                "Alice got a swap although the deposit ratio is too high"
            );
            steps::wait_for_balance(firefox, tabs, funding..=funding).await?;
            ctx.assert_bob_received_no_xmr().await;

            Ok(())
        },
    )
    .await;
}
