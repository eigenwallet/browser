use anyhow::{Context, Result, ensure};
use moksha_e2e::firefox::Firefox;
use moksha_e2e::steps::Tabs;
use moksha_e2e::{Run, steps};
use serde_json::{Value, json};
use std::time::Duration;
use swap_env::env;

const MAKER_PATIENCE: Duration = Duration::from_secs(15);

const DENIAL: Duration = Duration::from_secs(30);

const NO_SWAP: Duration = Duration::from_secs(10);

#[tokio::test]
async fn denied_offer() {
    swap_test_harness::setup_test(env::Regtest, None, None, |mut ctx| async move {
        let run = Run::start(
            "denied_offer",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        let (firefox, tabs) = (&run.firefox, &run.tabs);
        steps::create_wallet(firefox, tabs).await?;

        let btc = ctx.btc_amount();
        let funding = btc * 10;
        let deposit = run.deposit(&ctx, btc, funding).await?;
        steps::wait_for_offer(firefox, tabs).await?;
        deny_offer(firefox, tabs).await?;

        ensure!(
            tokio::time::timeout(MAKER_PATIENCE, ctx.alice_next_swap())
                .await
                .is_err(),
            "The maker got a swap although the person denied the offer"
        );
        ctx.assert_bob_received_no_xmr().await;
        let (received, spent) = received_and_spent(&ctx.esplora_url(), &deposit).await?;
        ensure!(
            received == funding && spent == 0,
            "The deposit is {funding} and no transaction must spend it, but electrs shows \
             {received} paid to {deposit} and {spent} spent outputs"
        );

        let on_site = swap_remains(firefox, &tabs.site, "swap-start", "site-after-denial").await?;
        let in_wallet = swap_remains(
            firefox,
            &tabs.wallet,
            "extension-dashboard",
            "wallet-after-denial",
        )
        .await?;
        ensure!(
            on_site == 0 && in_wallet == 0,
            "After the denial, the site shows {on_site} and the wallet shows {in_wallet} \
             swap cards and setup failure dialogs"
        );
        steps::wait_for_balance(firefox, tabs, funding..=funding).await?;

        Ok(())
    })
    .await;
}

async fn deny_offer(firefox: &Firefox, tabs: &Tabs) -> Result<()> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox.click("lock-bitcoin-deny", DENIAL).await?;
    firefox
        .wait_until(
            "the wallet to show its dashboard after the denial",
            DENIAL,
            "return !!document.querySelector('[data-testid=\"extension-dashboard\"]');",
            json!([]),
        )
        .await?;
    firefox.screenshot("denied").await
}

async fn swap_remains(
    firefox: &Firefox,
    tab: &str,
    no_swap: &str,
    screenshot: &str,
) -> Result<u64> {
    firefox.switch_to(tab).await?;
    firefox
        .wait_until(
            &format!(
                "{no_swap}, which a swap in setup or a setup failure hides, to be on the page \
                 after the denial"
            ),
            NO_SWAP,
            "return !!document.querySelector(`[data-testid=\"${arguments[0]}\"]`);",
            json!([no_swap]),
        )
        .await?;
    firefox.screenshot(screenshot).await?;

    firefox
        .script(
            "return document.querySelectorAll(
                 '[data-testid^=\"swap-card-\"], [data-testid=\"swap-setup-failure-dialog\"]'
             ).length;",
            json!([]),
        )
        .await?
        .as_u64()
        .context("The count of swap cards and setup failure dialogs is not a number")
}

async fn received_and_spent(esplora: &str, address: &str) -> Result<(bitcoin::Amount, u64)> {
    let stats: Value = reqwest::get(format!("{esplora}/address/{address}"))
        .await
        .with_context(|| format!("Could not ask electrs about {address}"))?
        .json()
        .await
        .with_context(|| {
            format!("electrs answered with something other than JSON for {address}")
        })?;

    let (mut received, mut spent) = (0, 0);
    for part in ["chain_stats", "mempool_stats"] {
        received += stats[part]["funded_txo_sum"]
            .as_u64()
            .with_context(|| format!("electrs gave no {part}.funded_txo_sum for {address}"))?;
        spent += stats[part]["spent_txo_count"]
            .as_u64()
            .with_context(|| format!("electrs gave no {part}.spent_txo_count for {address}"))?;
    }
    Ok((bitcoin::Amount::from_sat(received), spent))
}
