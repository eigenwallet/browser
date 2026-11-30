#![recursion_limit = "256"]

use anyhow::ensure;
use moksha_e2e::firefox::Firefox;
use moksha_e2e::steps::Tabs;
use moksha_e2e::{Run, steps};
use serde_json::json;
use std::time::Duration;
use swap::asb::FixedRate;
use swap::protocol::alice::{self, AliceState};
use swap_env::env;
use swap_test_harness::MakerQuote;

const SWAP: Duration = Duration::from_secs(900);

const NOTICE: Duration = Duration::from_secs(30);

const OVER_MAXIMUM: &str = "Amount exceeds the maker's maximum.";

#[tokio::test]
async fn deposit_over_maximum() {
    let quote = MakerQuote {
        min_buy: bitcoin::Amount::ZERO,
        max_buy: bitcoin::Amount::from_sat(2_000_000),
    };

    swap_test_harness::setup_test_with_quote(env::Regtest, None, None, quote, |mut ctx| async move {
        let run = Run::start(
            "deposit_over_maximum",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        let (firefox, tabs) = (&run.firefox, &run.tabs);
        steps::create_wallet(firefox, tabs).await?;

        let over = quote.max_buy + ctx.btc_amount();
        press_start_on_too_much(firefox, tabs, over).await?;

        let btc = ctx.btc_amount();
        run.deposit(&ctx, btc, btc * 10).await?;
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

async fn press_start_on_too_much(
    firefox: &Firefox,
    tabs: &Tabs,
    over: bitcoin::Amount,
) -> Result<(), anyhow::Error> {
    firefox.switch_to(&tabs.site).await?;
    firefox
        .wait_until(
            "the site to connect to the wallet",
            NOTICE,
            "return !!document.querySelector('[data-testid=\"swap-sats\"]');",
            json!([]),
        )
        .await?;
    if firefox.present("swap-tutorial-skip").await? {
        firefox.click("swap-tutorial-skip", NOTICE).await?;
    }
    firefox
        .fill("swap-sats", &format!("{:.8}", over.to_btc()), NOTICE)
        .await?;

    firefox.press("swap-start", NOTICE).await?;
    firefox
        .wait_until(
            "the notice that the amount is over the maximum",
            NOTICE,
            "return [...document.querySelectorAll('.MuiAlert-root')]
                 .some((alert) => alert.innerText.trim() === arguments[0]);",
            json!([OVER_MAXIMUM]),
        )
        .await?;
    firefox.screenshot("over-maximum").await?;

    firefox.switch_to(&tabs.wallet).await?;
    let asked = firefox.present("swap-addresses-monero").await?;
    ensure!(
        !asked,
        "The wallet asks for addresses although the amount is over the maximum"
    );
    firefox.switch_to(&tabs.site).await?;
    Ok(())
}
