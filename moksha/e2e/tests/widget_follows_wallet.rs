#![recursion_limit = "256"]

use anyhow::ensure;
use moksha_e2e::{Run, steps};
use serde_json::json;
use std::time::Duration;
use swap_env::env;

const NOTICE: Duration = Duration::from_secs(60);

const NOTICE_IS: &str = "const notice = document.querySelector('[data-testid=\"widget-notice\"]');
     return notice?.querySelector('h2')?.innerText.trim() === arguments[0];";

#[tokio::test]
async fn widget_follows_wallet() {
    swap_test_harness::setup_test(env::Regtest, None, None, |ctx| async move {
        let run = Run::start(
            "widget_follows_wallet",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        let (firefox, tabs) = (&run.firefox, &run.tabs);

        firefox.switch_to(&tabs.site).await?;
        firefox.enter_widget(NOTICE).await?;
        firefox
            .wait_until(
                "the widget to say that a wallet is required",
                NOTICE,
                NOTICE_IS,
                json!(["Wallet required"]),
            )
            .await?;
        firefox.screenshot("widget-wallet-required").await?;
        ensure!(
            !firefox.present("swap-sats").await?,
            "The widget shows the swap form before a wallet exists"
        );

        steps::create_wallet(firefox, tabs).await?;

        steps::wait_for_widget_form(firefox, tabs).await?;
        ensure!(
            !firefox.present("widget-notice").await?,
            "The widget shows a notice next to the swap form"
        );

        Ok(())
    })
    .await;
}
