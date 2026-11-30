#![recursion_limit = "256"]

use anyhow::{Context, ensure};
use moksha_e2e::{Run, steps};
use std::time::Duration;
use swap::asb::FixedRate;
use swap::protocol::alice::{self, AliceState};
use swap_env::env;
use swap_test_harness::alice_run_until::is_xmr_lock_transaction_sent;

const REFUND: Duration = Duration::from_secs(900);

const SWAP: Duration = Duration::from_secs(900);

#[tokio::test]
async fn refunded_then_reswap() {
    swap_test_harness::setup_test(env::Regtest, None, None, |mut ctx| async move {
        let run = Run::start(
            "refunded_then_reswap",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        let (firefox, tabs) = (&run.firefox, &run.tabs);
        steps::create_wallet(firefox, tabs).await?;

        let btc = ctx.btc_amount();
        let monero_address = ctx.bob_monero_receive_address().await;
        let deposit = steps::request_swap(firefox, tabs, btc, &monero_address).await?;
        let asked = steps::deposit_asked(firefox, tabs).await?;
        ctx.fund_bitcoin(&deposit, asked)
            .await
            .context("Could not pay the deposit")?;
        steps::sync_deposit(firefox, tabs).await?;
        let swap = run.approve_offer(&mut ctx).await?;

        let (alice, ()) = tokio::try_join!(
            async {
                alice::run_until(swap, is_xmr_lock_transaction_sent, FixedRate::default()).await
            },
            steps::wait_for_result(firefox, tabs, "Refunded", REFUND),
        )?;
        ensure!(
            matches!(alice, AliceState::XmrLockTransactionSent { .. }),
            "The maker was meant to stop after her Monero lock, but is {alice}"
        );
        ctx.assert_bob_received_no_xmr().await;
        steps::wait_for_balance(
            firefox,
            tabs,
            btc / 2..=asked - bitcoin::Amount::from_sat(1),
        )
        .await?;

        steps::request_funded_swap(firefox, tabs, btc / 2, &monero_address).await?;
        let second = run.approve_offer(&mut ctx).await?;

        let (second_alice, ()) = tokio::try_join!(
            async { alice::run(second, FixedRate::default()).await },
            steps::wait_for_result(firefox, tabs, "Completed", SWAP),
        )?;
        ensure!(
            matches!(second_alice, AliceState::BtcRedeemed),
            "Alice ended the second swap in {second_alice} rather than redeeming"
        );
        ctx.assert_bob_received_xmr().await;

        Ok(())
    })
    .await;
}
