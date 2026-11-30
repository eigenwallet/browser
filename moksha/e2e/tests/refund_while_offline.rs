#![recursion_limit = "256"]

use anyhow::{Context, ensure};
use moksha_e2e::{Run, steps};
use std::time::Duration;
use swap::asb::FixedRate;
use swap::protocol::alice::{self, AliceState};
use swap_env::env;
use swap_test_harness::alice_run_until::is_xmr_lock_transaction_sent;

const LOCK: Duration = Duration::from_secs(180);

const MAKER_LOCK: Duration = Duration::from_secs(300);

const TIMELOCK: Duration = Duration::from_secs(1500);

const REFUND: Duration = Duration::from_secs(600);

const AWAY_BLOCKS: u32 = 120;

#[tokio::test]
async fn refund_while_offline() {
    swap_test_harness::setup_test(env::Regtest, None, None, |mut ctx| async move {
        let mut run = Run::start(
            "refund_while_offline",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        steps::create_wallet(&run.firefox, &run.tabs).await?;

        let btc = ctx.btc_amount();
        let funding = btc * 10;
        let deposit = run.deposit(&ctx, btc, funding).await?;
        let swap = run.approve_offer(&mut ctx).await?;

        let alice = tokio::spawn(async move {
            alice::run_until(swap, is_xmr_lock_transaction_sent, FixedRate::default()).await
        });

        let esplora = ctx.esplora_url();
        steps::wait_until_spent(&esplora, &deposit, LOCK).await?;
        let locked_at = steps::tip_height(&esplora).await?;
        run.quit_browser().await?;
        let quit_at = steps::tip_height(&esplora).await?;
        ensure!(
            quit_at < locked_at + 60,
            "The browser was still there at block {quit_at}, too long after the lock at {locked_at}"
        );

        let alice = tokio::time::timeout(MAKER_LOCK, alice)
            .await
            .context("The maker did not lock her Monero in time")?
            .context("The maker's swap panicked")??;
        ensure!(
            matches!(alice, AliceState::XmrLockTransactionSent { .. }),
            "The maker was meant to stop after her Monero lock, but is {alice}"
        );

        steps::wait_for_tip(&esplora, locked_at + AWAY_BLOCKS, TIMELOCK).await?;

        run.reopen_browser().await?;
        steps::wait_for_result(&run.firefox, &run.tabs, "Refunded", REFUND).await?;
        ctx.assert_bob_received_no_xmr().await;
        steps::wait_for_balance(
            &run.firefox,
            &run.tabs,
            funding - btc / 10..=funding - bitcoin::Amount::from_sat(1),
        )
        .await?;

        Ok(())
    })
    .await;
}
