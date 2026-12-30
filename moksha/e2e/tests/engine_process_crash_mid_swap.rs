#![recursion_limit = "256"]

use anyhow::{Context, Result, ensure};
use moksha_e2e::{Run, steps};
use std::time::Duration;
use swap::asb::FixedRate;
use swap::protocol::alice::{self, AliceState};
use swap_env::env;
use swap_test_harness::browser::Browser;

const SWAP: Duration = Duration::from_secs(900);
const LOCK: Duration = Duration::from_secs(180);

#[tokio::test]
async fn engine_process_crash_mid_swap() {
    if Browser::from_env().expect("a known browser") != Browser::Chrome {
        return;
    }
    swap_test_harness::setup_test(env::Regtest, None, None, |mut ctx| async move {
        let mut run = Run::start(
            "engine_process_crash_mid_swap",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        steps::create_wallet(&run.firefox, &run.tabs).await?;

        let btc = ctx.btc_amount();
        let deposit = run.deposit(&ctx, btc, btc * 10).await?;
        let swap = run.approve_offer(&mut ctx).await?;
        let esplora = ctx.esplora_url();

        let (alice, ()) = tokio::try_join!(
            async {
                tokio::time::timeout(SWAP, alice::run(swap, FixedRate::default()))
                    .await
                    .context("Alice did not finish the swap")?
            },
            async {
                steps::wait_until_spent(&esplora, &deposit, LOCK).await?;
                run.firefox.switch_to(&run.tabs.wallet).await?;
                run.firefox.close_tab().await?;
                run.firefox.switch_to(&run.tabs.site).await?;
                run.firefox.stop_service_worker().await?;
                run.firefox.crash_engine_process().await?;
                Result::Ok(())
            },
        )?;
        run.tabs.wallet = steps::open_wallet_page(&run.firefox).await?;
        steps::wait_for_result(&run.firefox, &run.tabs, "Completed", SWAP).await?;

        ensure!(
            matches!(alice, AliceState::BtcRedeemed),
            "Alice ended in {alice} rather than redeeming"
        );
        ctx.assert_bob_received_xmr().await;

        Ok(())
    })
    .await;
}
