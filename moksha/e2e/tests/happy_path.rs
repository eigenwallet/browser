use anyhow::{Context, ensure};
use moksha_e2e::{Run, steps};
use std::time::Duration;
use swap::asb::FixedRate;
use swap::protocol::alice::{self, AliceState};
use swap_env::env;

const SWAP: Duration = Duration::from_secs(900);

#[tokio::test]
async fn happy_path() {
    swap_test_harness::setup_test(env::Regtest, None, None, |mut ctx| async move {
        let run = Run::start(
            "happy_path",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        let (firefox, tabs) = (&run.firefox, &run.tabs);
        steps::create_wallet(firefox, tabs).await?;

        let btc = ctx.btc_amount();
        let deposit =
            steps::request_swap(firefox, tabs, btc, &ctx.bob_monero_receive_address().await)
                .await?;
        ctx.fund_bitcoin(&deposit, btc * 10)
            .await
            .context("Could not fund the deposit address")?;
        steps::sync_deposit(firefox, tabs).await?;

        steps::wait_for_offer(firefox, tabs).await?;
        steps::approve_lock(firefox, tabs).await?;
        let swap = ctx.alice_next_swap().await;

        let (alice, ()) = tokio::try_join!(
            async { alice::run(swap, FixedRate::default()).await },
            steps::wait_for_result(firefox, tabs, "Completed", SWAP),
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
