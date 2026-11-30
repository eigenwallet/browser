#![recursion_limit = "256"]

use anyhow::{Context, ensure};
use moksha_e2e::{Run, steps};
use std::time::Duration;
use swap::asb::FixedRate;
use swap::protocol::alice::{self, AliceState};
use swap_env::env;

const SWAP: Duration = Duration::from_secs(900);

#[tokio::test]
async fn deposit_at_exact_minimum() {
    swap_test_harness::setup_test(env::Regtest, None, None, |mut ctx| async move {
        let run = Run::start(
            "deposit_at_exact_minimum",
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
        ensure!(
            asked >= btc,
            "The deposit page asks for {asked}, less than the {btc} entered on the site"
        );

        ctx.fund_bitcoin(&deposit, asked)
            .await
            .context("Could not pay the exact deposit")?;
        steps::sync_deposit(firefox, tabs).await?;
        let swap = run.approve_offer(&mut ctx).await?;

        let (alice, ()) = tokio::try_join!(
            async { alice::run(swap, FixedRate::default()).await },
            steps::wait_for_result(firefox, tabs, "Completed", SWAP),
        )?;

        ensure!(
            matches!(alice, AliceState::BtcRedeemed),
            "Alice ended in {alice} rather than redeeming"
        );
        ctx.assert_bob_received_xmr().await;
        steps::wait_for_balance(firefox, tabs, bitcoin::Amount::ZERO..=bitcoin::Amount::ZERO)
            .await?;

        Ok(())
    })
    .await;
}
