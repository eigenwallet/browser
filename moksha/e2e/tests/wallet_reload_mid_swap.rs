use anyhow::{Context, ensure};
use moksha_e2e::{Run, steps};
use std::time::Duration;
use swap::asb::FixedRate;
use swap::protocol::alice::{self, AliceState};
use swap_env::env;

const SWAP: Duration = Duration::from_secs(900);

const LOCK: Duration = Duration::from_secs(180);

#[tokio::test]
async fn wallet_reload_mid_swap() {
    swap_test_harness::setup_test(env::Regtest, None, None, |mut ctx| async move {
        let mut run = Run::start(
            "wallet_reload_mid_swap",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        steps::create_wallet(&run.firefox, &run.tabs).await?;

        let btc = ctx.btc_amount();
        let deposit = steps::request_swap(
            &run.firefox,
            &run.tabs,
            btc,
            &ctx.bob_monero_receive_address().await,
        )
        .await?;
        ctx.fund_bitcoin(&deposit, btc * 10)
            .await
            .context("Could not fund the deposit address")?;
        steps::sync_deposit(&run.firefox, &run.tabs).await?;

        steps::wait_for_offer(&run.firefox, &run.tabs).await?;
        steps::approve_lock(&run.firefox, &run.tabs).await?;
        let swap = ctx.alice_next_swap().await;
        let esplora = ctx.esplora_url();

        let (alice, ()) = tokio::try_join!(
            async { alice::run(swap, FixedRate::default()).await },
            async {
                steps::wait_until_spent(&esplora, &deposit, LOCK).await?;
                steps::reopen_wallet(&run.firefox, &mut run.tabs).await?;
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
