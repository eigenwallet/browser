#![recursion_limit = "256"]

use anyhow::{Context, ensure};
use moksha_e2e::firefox::Firefox;
use moksha_e2e::steps::Tabs;
use moksha_e2e::{Run, steps};
use serde_json::json;
use std::time::Duration;
use swap::asb::FixedRate;
use swap::protocol::alice::{self, AliceState};
use swap_env::env;

const SWAP: Duration = Duration::from_secs(900);

const FOUND: Duration = Duration::from_secs(180);

#[tokio::test]
async fn deposit_in_two_payments() {
    swap_test_harness::setup_test(env::Regtest, None, None, |mut ctx| async move {
        let run = Run::start(
            "deposit_in_two_payments",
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

        let part = asked * 60 / 100;
        ctx.fund_bitcoin(&deposit, part)
            .await
            .context("Could not pay the first part of the deposit")?;
        wait_for_partial_deposit(firefox, tabs, part).await?;

        ctx.fund_bitcoin(&deposit, part)
            .await
            .context("Could not pay the second part of the deposit")?;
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

        Ok(())
    })
    .await;
}

async fn wait_for_partial_deposit(
    firefox: &Firefox,
    tabs: &Tabs,
    part: bitcoin::Amount,
) -> Result<(), anyhow::Error> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox
        .wait_until(
            "the deposit page to show the first payment and ask for more",
            FOUND,
            "const pane = document.querySelector('[data-testid=\"swap-deposit-pane\"]');
             if (!pane) return false;
             const balance = pane.querySelector('[data-testid=\"swap-deposit-balance\"]');
             const shown = balance?.innerText.match(/([0-9.]+)\\s*BTC/);
             if (shown && Math.round(parseFloat(shown[1]) * 1e8) === arguments[0]) return true;
             document.querySelector('[data-testid=\"swap-deposit-sync\"]')?.click();
             return false;",
            json!([part.to_sat()]),
        )
        .await?;
    firefox.screenshot("partial-deposit").await?;
    Ok(())
}
