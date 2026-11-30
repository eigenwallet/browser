#![recursion_limit = "256"]

use anyhow::{Context, ensure};
use moksha_e2e::{Run, steps};
use std::time::Duration;
use swap::asb::FixedRate;
use swap::protocol::alice::{self, AliceState};
use swap_env::env;

const PUNISH: Duration = Duration::from_secs(900);

const REDEEM: Duration = Duration::from_secs(900);

const LOCK: Duration = Duration::from_secs(180);

#[tokio::test]
async fn punish_then_cooperative_redeem() {
    swap_test_harness::setup_test(env::Regtest, None, None, |mut ctx| async move {
        let mut run = Run::start(
            "punish_then_cooperative_redeem",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        steps::create_wallet(&run.firefox, &run.tabs).await?;

        let btc = ctx.btc_amount();
        let deposit = run.deposit(&ctx, btc, btc * 10).await?;
        let swap = run.approve_offer(&mut ctx).await?;

        steps::wait_until_spent(&ctx.esplora_url(), &deposit, LOCK).await?;
        run.quit_browser().await?;

        let alice = tokio::time::timeout(PUNISH, alice::run(swap, FixedRate::default()))
            .await
            .context("The maker did not punish while the browser was gone")??;
        ensure!(
            matches!(alice, AliceState::BtcPunished { .. }),
            "The maker was meant to punish, but ended in {alice}"
        );

        run.reopen_browser().await?;
        steps::wait_for_result(&run.firefox, &run.tabs, "Completed", REDEEM).await?;
        ctx.assert_bob_received_xmr().await;

        Ok(())
    })
    .await;
}
