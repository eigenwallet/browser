#![recursion_limit = "256"]

use anyhow::{Context, ensure};
use moksha_e2e::{Run, steps};
use std::time::Duration;
use swap::asb::FixedRate;
use swap::protocol::alice::{self, AliceState};
use swap_env::env;
use swap_test_harness::alice_run_until::is_xmr_lock_transaction_sent;

const SWAP: Duration = Duration::from_secs(900);

const PHRASE: &str =
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

#[tokio::test]
async fn sync_restore_swap() {
    swap_test_harness::setup_test(env::Regtest, None, None, |mut ctx| async move {
        let esplora = ctx.esplora_url();
        let monerod = ctx.monerod_url();
        let run = Run::start(
            "sync_restore_swap",
            &ctx.maker_websocket_multiaddr(),
            &esplora,
            &monerod,
        )
        .await?;
        steps::turn_off_on_chain_backup(&run.firefox, &run.tabs).await?;
        steps::restore_wallet(&run.firefox, &run.tabs, PHRASE).await?;

        let btc = ctx.btc_amount();
        run.deposit(&ctx, btc, btc * 10).await?;
        let swap = run.approve_offer(&mut ctx).await?;

        let stopped =
            alice::run_until(swap, is_xmr_lock_transaction_sent, FixedRate::default()).await?;
        ensure!(
            matches!(stopped, AliceState::XmrLockTransactionSent { .. }),
            "Alice was meant to stop after her Monero lock, but is {stopped}"
        );

        steps::wait_until_synced(&run.firefox, &run.tabs).await?;
        let run = run
            .new_browser(&esplora, &monerod)
            .await
            .context("Could not open the second browser")?;

        ctx.restart_alice_after(Duration::ZERO).await;
        let resumed = ctx.alice_next_swap().await;
        let (alice, ()) = tokio::try_join!(
            async { alice::run(resumed, FixedRate::default()).await },
            async {
                steps::restore_wallet(&run.firefox, &run.tabs, PHRASE).await?;
                steps::wait_for_result(&run.firefox, &run.tabs, "Completed", SWAP).await
            },
        )?;

        ensure!(
            matches!(alice, AliceState::BtcRedeemed),
            "Alice ended in {alice} rather than redeeming"
        );
        ctx.assert_bob_received_xmr().await;

        Ok(())
    })
    .await;
}
