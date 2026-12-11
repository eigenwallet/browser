#![recursion_limit = "256"]

use anyhow::{Context, Result, ensure};
use moksha_e2e::firefox::Firefox;
use moksha_e2e::steps::{FailureShown, Tabs};
use moksha_e2e::{Run, steps};
use serde_json::json;
use std::time::Duration;
use swap_env::env;

const STEP: Duration = Duration::from_secs(60);

#[tokio::test]
async fn withdraw_before_lock() {
    swap_test_harness::setup_test(env::Regtest, None, None, |ctx| async move {
        let run = Run::start(
            "withdraw_before_lock",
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
        steps::wait_for_offer(firefox).await?;

        let target = target_address();
        let esplora = ctx.esplora_url();
        let txid = withdraw_all(firefox, tabs, &target).await?;
        let paid = steps::paid_to(&esplora, &txid, &target).await?;
        ensure!(
            paid > bitcoin::Amount::ZERO && paid < funding,
            "Transaction {txid} pays {paid} to {target}, which is not the deposit of {funding} \
             without a fee"
        );

        steps::approve_lock(firefox, tabs).await?;

        let on_site = steps::setup_failure(firefox, tabs, FailureShown::OnSite).await?;
        ensure!(
            on_site.contains("The setup was interrupted"),
            "The site shows {on_site:?}, which does not say that the swap did not start"
        );

        ctx.assert_bob_received_no_xmr().await;
        let (received, spent) = steps::received_and_spent(&esplora, &deposit).await?;
        ensure!(
            received == funding && spent == 1,
            "The deposit is {funding} and only the withdrawal must spend it, but electrs shows \
             {received} paid to {deposit} and {spent} spent outputs"
        );
        steps::wait_for_balance(firefox, tabs, bitcoin::Amount::ZERO..=bitcoin::Amount::ZERO)
            .await?;

        Ok(())
    })
    .await;
}

fn target_address() -> String {
    let secp = bitcoin::secp256k1::Secp256k1::new();
    let key = bitcoin::secp256k1::SecretKey::from_slice(&[7; 32])
        .expect("32 bytes in the range are a secret key");
    let public = bitcoin::CompressedPublicKey(key.public_key(&secp));

    bitcoin::Address::p2wpkh(&public, bitcoin::Network::Regtest).to_string()
}

async fn withdraw_all(firefox: &Firefox, tabs: &Tabs, address: &str) -> Result<String> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox
        .script("location.hash = 'withdraw';", json!([]))
        .await?;
    wait_for_phase(firefox, "details").await?;
    ensure!(
        firefox.present("withdraw-swap-start").await?,
        "The Withdraw screen does not say that a swap is about to start"
    );

    firefox.fill("withdraw-address", address, STEP).await?;
    firefox.click("withdraw-all", STEP).await?;
    firefox
        .wait_until(
            "Construct transaction to act",
            STEP,
            "const button = document.querySelector('[data-testid=\"withdraw-construct\"]');
             return button.getAttribute('aria-disabled') !== 'true'
                 && button.getAnimations().length === 0;",
            json!([]),
        )
        .await?;
    firefox.screenshot("withdraw-during-offer").await?;
    firefox.click("withdraw-construct", STEP).await?;

    wait_for_phase(firefox, "confirm").await?;
    firefox.click("withdraw-publish", STEP).await?;
    wait_for_phase(firefox, "published").await?;
    firefox.screenshot("withdraw-published").await?;

    let txid = firefox
        .script(
            "return document.querySelector('[data-testid=\"withdraw-txid\"]').textContent;",
            json!([]),
        )
        .await?;
    Ok(txid
        .as_str()
        .context("The hash of the published withdrawal is no string")?
        .to_owned())
}

async fn wait_for_phase(firefox: &Firefox, phase: &str) -> Result<()> {
    firefox
        .wait_until(
            &format!("the Withdraw screen to be in phase {phase}"),
            STEP,
            "return document.querySelector('[data-testid=\"withdraw-step\"]')
                 ?.dataset.phase === arguments[0];",
            json!([phase]),
        )
        .await?;
    Ok(())
}
