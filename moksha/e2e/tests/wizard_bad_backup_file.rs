#![recursion_limit = "256"]

use anyhow::{Context, ensure};
use moksha_e2e::{Run, steps};
use serde_json::json;
use std::time::Duration;
use swap_env::env;

const ANSWER: Duration = Duration::from_secs(60);

#[tokio::test]
async fn wizard_bad_backup_file() {
    swap_test_harness::setup_test(env::Regtest, None, None, |ctx| async move {
        let run = Run::start(
            "wizard_bad_backup_file",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        let (firefox, tabs) = (&run.firefox, &run.tabs);

        let junk = run.firefox.output().join("junk.zip");
        std::fs::write(&junk, b"these bytes are no backup")
            .context("Could not write the junk file")?;

        steps::choose_setup_route(firefox, tabs, "setup-restore-backup").await?;
        firefox.upload("setup-backup-file", &junk, ANSWER).await?;
        firefox.click("setup-backup-restore", ANSWER).await?;

        let shown = firefox.text("setup-engine-error", ANSWER).await?;
        ensure!(
            !shown.is_empty(),
            "The wizard refused the file without a reason"
        );
        let disabled = firefox
            .script(
                "return document.querySelector('[data-testid=\"setup-backup-restore\"]')?.disabled;",
                json!([]),
            )
            .await?;
        ensure!(
            disabled == serde_json::Value::Bool(true),
            "The restore button works although the engine refused the file: {shown:?}"
        );
        firefox.screenshot("bad-backup").await?;

        firefox.click("setup-route-back", ANSWER).await?;
        firefox
            .wait_until(
                "the route choice to be back",
                ANSWER,
                "return !!document.querySelector('[data-testid=\"setup-screen-choices\"]');",
                json!([]),
            )
            .await?;
        steps::create_wallet(firefox, tabs).await?;

        Ok(())
    })
    .await;
}
