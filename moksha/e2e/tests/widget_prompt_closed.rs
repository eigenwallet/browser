#![recursion_limit = "256"]

use anyhow::ensure;
use moksha_e2e::{Run, steps};
use std::time::Duration;
use swap_env::env;

const MAKER_PATIENCE: Duration = Duration::from_secs(15);

const SHOWN_REPORT: Duration = Duration::from_secs(1);

#[tokio::test]
async fn widget_prompt_closed() {
    swap_test_harness::setup_test(env::Regtest, None, None, |mut ctx| async move {
        let run = Run::start(
            "widget_prompt_closed",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        let (firefox, tabs) = (&run.firefox, &run.tabs);
        steps::create_wallet(firefox, tabs).await?;

        steps::start_on_site(firefox, tabs, ctx.btc_amount()).await?;
        ensure!(
            firefox.present("widget-setup-overlay").await?,
            "The widget holds the start but shows no overlay that sends the person to the extension"
        );
        steps::wait_for_prompt(firefox, "swap-addresses-pane").await?;
        tokio::time::sleep(SHOWN_REPORT).await;
        firefox.close_tab().await?;

        steps::wait_for_start_released(firefox, tabs).await?;

        ensure!(
            tokio::time::timeout(MAKER_PATIENCE, ctx.alice_next_swap())
                .await
                .is_err(),
            "Alice got a swap although the prompt window was closed"
        );
        ctx.assert_bob_received_no_xmr().await;
        ensure!(
            firefox.find_tab(steps::PROMPT_PAGE).await?.is_none(),
            "The extension opened the prompt window again after the person closed it"
        );

        Ok(())
    })
    .await;
}
