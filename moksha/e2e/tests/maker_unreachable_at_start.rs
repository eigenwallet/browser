#![recursion_limit = "256"]

use anyhow::{Context, Result, ensure};
use moksha_e2e::{Run, steps};
use serde_json::json;
use std::time::Duration;
use swap_env::env;

const SILENCE: Duration = Duration::from_secs(60);

const PAGE: Duration = Duration::from_secs(60);

#[tokio::test]
async fn maker_unreachable_at_start() {
    swap_test_harness::setup_test(env::Regtest, None, None, |ctx| async move {
        let dead = unreachable_maker(&ctx.maker_websocket_multiaddr())?;
        let run = Run::start(
            "maker_unreachable_at_start",
            &dead,
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        let (firefox, tabs) = (&run.firefox, &run.tabs);
        steps::create_wallet(firefox, tabs).await?;

        firefox.switch_to(&tabs.site).await?;
        firefox
            .wait_until(
                "the site to show the inert swap form",
                PAGE,
                "return !!document.querySelector('[aria-label=\"Bitcoin amount (fees included)\"]');",
                json!([]),
            )
            .await?;
        firefox.screenshot("inert-form").await?;

        tokio::time::sleep(SILENCE).await;
        let live = firefox.present("swap-sats").await?;
        ensure!(
            !live,
            "The form took an amount although the maker is unreachable"
        );
        firefox.screenshot("still-inert").await?;

        firefox.switch_to(&tabs.wallet).await?;
        let wallet_shows = firefox
            .script(
                "return {
                     swaps: document.querySelectorAll('[data-testid^=\"swap-card-\"]').length,
                     questions: document.querySelectorAll(
                         '[data-testid=\"swap-addresses-monero\"], [data-testid=\"lock-bitcoin-confirm\"]').length,
                 };",
                json!([]),
            )
            .await?;
        ensure!(
            wallet_shows["swaps"] == 0 && wallet_shows["questions"] == 0,
            "The wallet shows a swap or a question although the maker is unreachable: {wallet_shows}"
        );
        firefox.screenshot("wallet-untouched").await?;

        Ok(())
    })
    .await;
}

fn unreachable_maker(maker: &str) -> Result<String> {
    let free = std::net::TcpListener::bind(("127.0.0.1", 0))
        .context("Could not reserve a port")?
        .local_addr()
        .context("The reserved port has no address")?
        .port();

    let start = maker
        .find("/tcp/")
        .with_context(|| format!("No TCP port in the maker address {maker}"))?
        + "/tcp/".len();
    let end = start
        + maker[start..]
            .find('/')
            .with_context(|| format!("Nothing follows the TCP port in {maker}"))?;
    Ok(format!("{}{}{}", &maker[..start], free, &maker[end..]))
}
