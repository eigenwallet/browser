#![recursion_limit = "256"]

use anyhow::bail;
use moksha_e2e::{Run, steps};
use std::time::Duration;
use swap_env::env;

const NEW_WIDGET: Duration = Duration::from_secs(60);

const POLL: Duration = Duration::from_millis(250);

#[tokio::test]
async fn extension_restart_under_widget() {
    swap_test_harness::setup_test(env::Regtest, None, None, |ctx| async move {
        let run = Run::start(
            "extension_restart_under_widget",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        let (firefox, tabs) = (&run.firefox, &run.tabs);
        steps::create_wallet(firefox, tabs).await?;
        steps::wait_for_widget_form(firefox, tabs).await?;
        firefox.switch_to(&tabs.site).await?;
        let ended = firefox.widget_address().await?;

        firefox.restart_extension().await?;

        let deadline = tokio::time::Instant::now() + NEW_WIDGET;
        loop {
            if matches!(firefox.widget_address().await, Ok(address) if address != ended) {
                break;
            }
            if tokio::time::Instant::now() >= deadline {
                bail!("The swap tag kept the widget of the extension that Firefox ended");
            }
            tokio::time::sleep(POLL).await;
        }
        firefox.screenshot("widget-after-restart").await?;

        steps::start_on_site(firefox, tabs, ctx.btc_amount()).await?;
        steps::wait_for_prompt(firefox, "swap-addresses-pane").await?;

        Ok(())
    })
    .await;
}
