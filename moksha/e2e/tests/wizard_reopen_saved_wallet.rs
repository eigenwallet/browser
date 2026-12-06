#![recursion_limit = "256"]

use anyhow::ensure;
use moksha_e2e::{Run, steps};
use serde_json::json;
use std::time::Duration;
use swap_env::env;

const SCREEN: Duration = Duration::from_secs(60);

#[tokio::test]
async fn wizard_reopen_saved_wallet() {
    swap_test_harness::setup_test(env::Regtest, None, None, |ctx| async move {
        let run = Run::start(
            "wizard_reopen_saved_wallet",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        let (firefox, tabs) = (&run.firefox, &run.tabs);
        steps::create_wallet(firefox, tabs).await?;
        let address = steps::receive_address(firefox, tabs).await?;

        firefox
            .script("location.hash = 'settings/wallet';", json!([]))
            .await?;
        steps::press_and_wait_for_reload(firefox, "extension-engine-close").await?;
        firefox.script("location.hash = '';", json!([])).await?;

        firefox
            .wait_until(
                "the saved wallet to be listed",
                SCREEN,
                "return !!document.querySelector('[data-testid=\"setup-wallet-list\"]');",
                json!([]),
            )
            .await?;
        firefox.screenshot("saved-wallet-listed").await?;

        firefox.click("setup-route-back", SCREEN).await?;
        let choices = firefox.text("setup-screen-choices", SCREEN).await?;
        ensure!(
            choices.contains("1 wallet saved in this browser"),
            "The route choice does not offer the saved wallet: {choices:?}"
        );
        firefox.screenshot("saved-wallet-offered").await?;

        steps::choose_setup_route(firefox, tabs, "setup-open-wallet").await?;
        firefox
            .wait_until(
                "the saved wallet to be listed again",
                SCREEN,
                "return !!document.querySelector('[data-testid=\"setup-wallet-list\"]');",
                json!([]),
            )
            .await?;
        firefox.click("setup-choose-continue", SCREEN).await?;
        firefox
            .wait_until(
                "the wallet to be open again",
                SCREEN,
                "return !!document.querySelector(
                     '[data-testid=\"extension-dashboard\"], [data-testid^=\"swap-card-\"]');",
                json!([]),
            )
            .await?;

        let reopened = steps::receive_address(firefox, tabs).await?;
        ensure!(
            reopened == address,
            "The reopened wallet shows {reopened}, but the wallet had {address}"
        );

        Ok(())
    })
    .await;
}
