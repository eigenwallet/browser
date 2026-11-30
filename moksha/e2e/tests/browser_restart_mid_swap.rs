#![recursion_limit = "256"]

use anyhow::{Result, ensure};
use moksha_e2e::{Run, steps};
use std::time::Duration;
use swap::asb::FixedRate;
use swap::protocol::alice::{self, AliceState};
use swap_env::env;
use swap_test_harness::TestContext;
use swap_test_harness::alice_run_until::{is_btc_lock_transaction_seen, is_encsig_learned};

const SWAP: Duration = Duration::from_secs(900);

#[tokio::test]
async fn browser_restart_mid_swap() {
    swap_test_harness::setup_test(env::Regtest, None, None, |mut ctx| async move {
        let mut run = Run::start(
            "browser_restart_mid_swap",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        steps::create_wallet(&run.firefox, &run.tabs).await?;

        let btc = ctx.btc_amount();
        run.deposit(&ctx, btc, btc * 10).await?;
        let swap = run.approve_offer(&mut ctx).await?;

        let swap = hold_alice(&mut ctx, swap, is_btc_lock_transaction_seen).await?;
        run.restart_browser().await?;

        let swap = hold_alice(&mut ctx, swap, is_encsig_learned).await?;
        run.restart_browser().await?;

        let (alice, ()) = tokio::try_join!(
            async { alice::run(swap, FixedRate::default()).await },
            steps::wait_for_result(&run.firefox, &run.tabs, "Completed", SWAP),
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

async fn hold_alice(
    ctx: &mut TestContext,
    swap: alice::Swap,
    hold: fn(&AliceState) -> bool,
) -> Result<alice::Swap> {
    let held = alice::run_until(swap, hold, FixedRate::default()).await?;
    ensure!(hold(&held), "Alice was meant to hold the swap, but is {held}");

    ctx.restart_alice().await;
    let resumed = ctx.alice_next_swap().await;
    ensure!(
        hold(&resumed.state),
        "Alice came back in {}, not where she held the swap",
        resumed.state
    );
    Ok(resumed)
}
