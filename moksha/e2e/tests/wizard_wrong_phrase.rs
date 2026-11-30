#![recursion_limit = "256"]

use anyhow::ensure;
use moksha_e2e::{Run, steps};
use serde_json::json;
use std::time::Duration;
use swap_env::env;

const ANSWER: Duration = Duration::from_secs(60);

const PHRASE: &str =
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

const WRONG_CHECKSUM: &str =
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon";

#[tokio::test]
async fn wizard_wrong_phrase() {
    swap_test_harness::setup_test(env::Regtest, None, None, |ctx| async move {
        let run = Run::start(
            "wizard_wrong_phrase",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        let (firefox, tabs) = (&run.firefox, &run.tabs);

        steps::choose_setup_route(firefox, tabs, "setup-existing-seed").await?;

        let eleven = PHRASE.rsplit_once(' ').expect("twelve words").0;
        firefox.fill("setup-seed-input", eleven, ANSWER).await?;
        firefox.click("setup-choose-continue", ANSWER).await?;
        let shown = firefox.text("setup-engine-error", ANSWER).await?;
        ensure!(
            !shown.is_empty(),
            "The wizard refused the eleven words without a reason"
        );
        firefox.screenshot("eleven-words").await?;

        firefox
            .fill("setup-seed-input", WRONG_CHECKSUM, ANSWER)
            .await?;
        firefox.click("setup-choose-continue", ANSWER).await?;
        let shown = firefox.text("setup-engine-error", ANSWER).await?;
        ensure!(
            !shown.is_empty(),
            "The wizard refused the phrase without a reason"
        );
        let disabled = firefox
            .script(
                "return document.querySelector('[data-testid=\"setup-choose-continue\"]')?.disabled;",
                json!([]),
            )
            .await?;
        ensure!(
            disabled == serde_json::Value::Bool(true),
            "The restore button works although the engine refused the phrase: {shown:?}"
        );
        firefox.screenshot("wrong-checksum").await?;

        firefox.fill("setup-seed-input", PHRASE, ANSWER).await?;
        firefox.click("setup-choose-continue", ANSWER).await?;
        firefox
            .wait_until(
                "the wallet to be restored",
                ANSWER,
                "return !!document.querySelector(
                     '[data-testid=\"extension-dashboard\"], [data-testid^=\"swap-card-\"]');",
                json!([]),
            )
            .await?;
        firefox.screenshot("wallet-restored").await?;

        Ok(())
    })
    .await;
}
