use anyhow::{Context, ensure};
use moksha_e2e::{Run, steps};
use std::time::Duration;
use swap::asb::FixedRate;
use swap::protocol::alice::{self, AliceState};
use swap_env::env;
use swap_test_harness::alice_run_until::is_xmr_lock_transaction_sent;

const REFUND: Duration = Duration::from_secs(900);

const LOCK: Duration = Duration::from_secs(180);

const UNREACHABLE_MONERO_DAEMON: &str = "http://127.0.0.1:1";

#[tokio::test]
async fn refund_without_monero() {
    swap_test_harness::setup_test(env::Regtest, None, None, |mut ctx| async move {
        let run = Run::start(
            "refund_without_monero",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        let (firefox, tabs) = (&run.firefox, &run.tabs);
        steps::create_wallet(firefox, tabs).await?;

        let btc = ctx.btc_amount();
        let funding = btc * 10;
        let deposit =
            steps::request_swap(firefox, tabs, btc, &ctx.bob_monero_receive_address().await)
                .await?;
        ctx.fund_bitcoin(&deposit, funding)
            .await
            .context("Could not fund the deposit address")?;
        steps::sync_deposit(firefox, tabs).await?;

        steps::wait_for_offer(firefox, tabs).await?;
        steps::approve_lock(firefox, tabs).await?;
        let swap = ctx.alice_next_swap().await;
        let esplora = ctx.esplora_url();

        let (alice, ()) = tokio::try_join!(
            async {
                alice::run_until(swap, is_xmr_lock_transaction_sent, FixedRate::default()).await
            },
            async {
                steps::wait_until_spent(&esplora, &deposit, LOCK).await?;
                steps::use_backends(firefox, tabs, &esplora, UNREACHABLE_MONERO_DAEMON).await?;
                steps::wait_for_result(firefox, tabs, "Refunded", REFUND).await
            },
        )?;

        ensure!(
            matches!(alice, AliceState::XmrLockTransactionSent { .. }),
            "Alice was meant to stop after her Monero lock, but is {alice}"
        );
        ctx.assert_bob_received_no_xmr().await;
        steps::wait_for_balance(firefox, tabs, funding - btc / 10..=funding).await?;

        Ok(())
    })
    .await;
}
