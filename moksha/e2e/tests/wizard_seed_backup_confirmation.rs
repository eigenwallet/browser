#![recursion_limit = "256"]

use anyhow::ensure;
use moksha_e2e::{Run, steps};
use serde_json::json;
use std::time::Duration;
use swap_env::env;

const SCREEN: Duration = Duration::from_secs(60);

#[tokio::test]
async fn wizard_seed_backup_confirmation() {
    swap_test_harness::setup_test(env::Regtest, None, None, |ctx| async move {
        let run = Run::start(
            "wizard_seed_backup_confirmation",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        let (firefox, tabs) = (&run.firefox, &run.tabs);

        steps::choose_setup_route(firefox, tabs, "setup-new-seed").await?;
        let words = wait_for_backup_screen(firefox).await?;
        ensure!(
            words == 12,
            "The backup screen shows {words} words rather than twelve"
        );
        firefox.screenshot("backup-screen").await?;

        let disabled = firefox
            .script(
                "return document.querySelector('[data-testid=\"setup-backup-continue\"]')?.disabled;",
                json!([]),
            )
            .await?;
        ensure!(
            disabled == serde_json::Value::Bool(true),
            "The wallet can be created without confirming the backup"
        );

        firefox.click("setup-backup-import", SCREEN).await?;
        firefox
            .wait_until(
                "the route choice to be back",
                SCREEN,
                "return !!document.querySelector('[data-testid=\"setup-screen-choices\"]');",
                json!([]),
            )
            .await?;
        firefox.screenshot("back-at-choices").await?;
        steps::choose_setup_route(firefox, tabs, "setup-new-seed").await?;
        let words = wait_for_backup_screen(firefox).await?;
        ensure!(
            words == 12,
            "The second backup screen shows {words} words rather than twelve"
        );

        firefox
            .wait_until(
                "the written-down confirmation to be checked",
                SCREEN,
                "const confirm = document.querySelector('[data-testid=\"setup-screen-backup\"] input[type=checkbox]');
                 if (!confirm || confirm.disabled) return false;
                 if (!confirm.checked) confirm.click();
                 return confirm.checked;",
                json!([]),
            )
            .await?;
        firefox.press("setup-backup-continue", SCREEN).await?;
        firefox
            .wait_until(
                "the wallet to be created",
                SCREEN,
                "return !!document.querySelector('[data-testid=\"extension-dashboard\"]');",
                json!([]),
            )
            .await?;
        firefox.screenshot("wallet-created").await?;

        Ok(())
    })
    .await;
}

async fn wait_for_backup_screen(
    firefox: &moksha_e2e::firefox::Firefox,
) -> Result<u64, anyhow::Error> {
    let words = firefox
        .wait_until(
            "the backup screen to show the recovery phrase",
            SCREEN,
            "const screen = document.querySelector('[data-testid=\"setup-screen-backup\"]');
             if (!screen || !screen.querySelector('[data-testid=\"seed-warning\"]')) return false;
             const words = [...screen.querySelectorAll('[data-testid=\"seed-words\"] li')]
                 .map((word) => word.lastElementChild.innerText.trim());
             if (words.length === 0 || !words.every((word) => /^[a-z]+$/.test(word))) return false;
             return words.length;",
            json!([]),
        )
        .await?;
    words
        .as_u64()
        .ok_or_else(|| anyhow::anyhow!("The word count is not a number: {words}"))
}
