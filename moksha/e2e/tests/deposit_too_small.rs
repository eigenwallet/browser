use anyhow::{Context, ensure};
use moksha_e2e::{Run, steps};
use rust_decimal::Decimal;
use std::time::Duration;
use swap_env::config::RefundPolicy;
use swap_env::env;

const SWAP_AMOUNT: bitcoin::Amount = bitcoin::Amount::from_sat(10_000);

const MAKER_PATIENCE: Duration = Duration::from_secs(15);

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
            let deposit = steps::request_swap(
                firefox,
                tabs,
                SWAP_AMOUNT,
                &ctx.bob_monero_receive_address().await,
            )
            .await?;
            ctx.fund_bitcoin(&deposit, funding)
                .await
                .context("Could not fund the deposit address")?;
            steps::sync_deposit(firefox, tabs).await?;

            let shown = steps::setup_failure(firefox, &tabs.wallet).await?;
            ensure!(
                shown.contains("Anti-spam deposit") && shown.contains("minimum required"),
                "The wallet shows {shown:?}, which is not the anti-spam deposit rejection"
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
