#![recursion_limit = "256"]

use anyhow::{Context, Result, ensure};
use moksha_e2e::firefox::Firefox;
use moksha_e2e::steps::Tabs;
use moksha_e2e::{Run, steps};
use serde_json::json;
use std::time::Duration;
use swap_env::env;

const STEP: Duration = Duration::from_secs(60);

#[tokio::test]
async fn withdraw_bitcoin() {
    swap_test_harness::setup_test(env::Regtest, None, None, |ctx| async move {
        let run = Run::start(
            "withdraw_bitcoin",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        let (firefox, tabs) = (&run.firefox, &run.tabs);
        steps::create_wallet(firefox, tabs).await?;

        let wallet_address = steps::receive_address(firefox, tabs).await?;
        let funding = ctx.btc_amount();
        ctx.fund_bitcoin(&wallet_address, funding)
            .await
            .context("Could not fund the receive address")?;
        steps::wait_for_balance(firefox, tabs, funding..=funding).await?;

        let target = target_address();
        let esplora = ctx.esplora_url();

        let too_much = funding + bitcoin::Amount::ONE_BTC;
        let said = ask_for_too_much(firefox, tabs, &target, too_much).await?;
        let expected = format!(
            "You specified {} BTC, but the wallet has only {} BTC.",
            too_much.to_string_in(bitcoin::Denomination::Bitcoin),
            funding.to_string_in(bitcoin::Denomination::Bitcoin)
        );
        ensure!(
            said == expected,
            "The Withdraw screen says {said:?} rather than {expected:?}"
        );

        let part = bitcoin::Amount::from_sat(250_000);
        let first = withdraw(firefox, tabs, &target, Some(part), Answer::Publish)
            .await?
            .context("The published withdrawal shows no transaction")?;
        ensure!(
            first.amount == part,
            "The Withdraw screen shows {} for a withdrawal of {part}",
            first.amount
        );
        let paid = steps::paid_to(&esplora, &first.txid, &target).await?;
        ensure!(
            paid == part,
            "Transaction {} pays {paid} to {target} rather than {part}",
            first.txid
        );

        let discarded = withdraw(firefox, tabs, &target, None, Answer::Discard).await?;
        ensure!(
            discarded.is_none(),
            "A discarded withdrawal shows a transaction"
        );
        let (received, _) = steps::received_and_spent(&esplora, &target).await?;
        ensure!(
            received == part,
            "{target} received {received} after a discarded withdrawal, rather than {part}"
        );

        let rest = withdraw(firefox, tabs, &target, None, Answer::Publish)
            .await?
            .context("The published withdrawal shows no transaction")?;
        let paid = steps::paid_to(&esplora, &rest.txid, &target).await?;
        ensure!(
            paid == rest.amount,
            "Transaction {} pays {paid} to {target} rather than {}",
            rest.txid,
            rest.amount
        );
        let total = first.amount + first.fee + rest.amount + rest.fee;
        ensure!(
            total == funding,
            "The withdrawals and their fees are {total}, but the Bitcoin wallet held {funding}"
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

enum Answer {
    Publish,
    Discard,
}

struct Withdrawn {
    txid: String,
    amount: bitcoin::Amount,
    fee: bitcoin::Amount,
}

async fn withdraw(
    firefox: &Firefox,
    tabs: &Tabs,
    address: &str,
    amount: Option<bitcoin::Amount>,
    answer: Answer,
) -> Result<Option<Withdrawn>> {
    let (receives, fee, hash) = construct(firefox, tabs, address, amount).await?;
    firefox.screenshot("withdraw-confirm").await?;

    if let Answer::Discard = answer {
        firefox.click("withdraw-discard", STEP).await?;
        wait_for_phase(firefox, "details").await?;
        let notice = notice(firefox).await?;
        ensure!(
            notice.is_none(),
            "After a discard the Withdraw screen says {notice:?}"
        );
        let address = value(firefox, "withdraw-address").await?;
        ensure!(
            address.is_empty(),
            "After a discard the Withdraw screen still shows the address {address}"
        );
        firefox.screenshot("withdraw-discarded").await?;
        return Ok(None);
    }

    firefox.click("withdraw-publish", STEP).await?;
    wait_for_phase(firefox, "published").await?;
    let txid = value(firefox, "withdraw-txid").await?;
    ensure!(
        txid == hash,
        "The Withdraw screen shows the hash {txid} after it showed {hash} for the same transaction"
    );
    ensure!(
        hash_is_link(firefox).await?,
        "The hash of the published transaction is no link"
    );
    firefox.screenshot("withdraw-published").await?;

    Ok(Some(Withdrawn {
        txid,
        amount: receives,
        fee,
    }))
}

async fn ask_for_too_much(
    firefox: &Firefox,
    tabs: &Tabs,
    address: &str,
    amount: bitcoin::Amount,
) -> Result<String> {
    ask(firefox, tabs, address, Some(amount)).await?;
    firefox
        .wait_until(
            "the withdrawal of too much to end",
            STEP,
            "return document.querySelector('[data-testid=\"withdraw-step\"]')
                 ?.dataset.phase === 'details'
                 && !!document.querySelector('[data-testid=\"withdraw-notice\"]');",
            json!([]),
        )
        .await?;
    firefox.screenshot("withdraw-too-much").await?;

    notice(firefox)
        .await?
        .context("The Withdraw screen says nothing after a withdrawal of too much")
}

async fn construct(
    firefox: &Firefox,
    tabs: &Tabs,
    address: &str,
    amount: Option<bitcoin::Amount>,
) -> Result<(bitcoin::Amount, bitcoin::Amount, String)> {
    ask(firefox, tabs, address, amount).await?;

    wait_for_phase(firefox, "confirm").await?;
    let receives = shown_amount(firefox, "withdraw-receives").await?;
    let fee = shown_amount(firefox, "withdraw-fee").await?;
    ensure!(
        fee > bitcoin::Amount::ZERO,
        "The Withdraw screen shows no fee for the transaction"
    );
    let to = value(firefox, "withdraw-to").await?;
    ensure!(
        to == address,
        "The transaction on the Withdraw screen pays to {to} rather than {address}"
    );
    let hash = value(firefox, "withdraw-txid").await?;
    ensure!(
        hash.len() == 64,
        "The Withdraw screen shows {hash:?}, which is no transaction hash"
    );
    ensure!(
        !hash_is_link(firefox).await?,
        "The hash is a link before the transaction is published"
    );

    Ok((receives, fee, hash))
}

async fn ask(
    firefox: &Firefox,
    tabs: &Tabs,
    address: &str,
    amount: Option<bitcoin::Amount>,
) -> Result<()> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox
        .script("location.hash = 'withdraw';", json!([]))
        .await?;
    wait_for_step(firefox).await?;
    if firefox.present("withdraw-done").await? {
        firefox.click("withdraw-done", STEP).await?;
    }
    wait_for_phase(firefox, "details").await?;

    firefox.fill("withdraw-address", address, STEP).await?;
    match amount {
        Some(amount) => {
            firefox
                .fill("withdraw-amount", &format!("{:.8}", amount.to_btc()), STEP)
                .await?
        }
        None => firefox.click("withdraw-all", STEP).await?,
    }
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
    firefox.screenshot("withdraw-enter").await?;
    firefox.click("withdraw-construct", STEP).await?;

    Ok(())
}

async fn notice(firefox: &Firefox) -> Result<Option<String>> {
    let notice = firefox
        .script(
            "return document.querySelector('[data-testid=\"withdraw-notice\"]')?.textContent
                 ?? null;",
            json!([]),
        )
        .await?;
    Ok(notice.as_str().map(str::to_owned))
}

async fn hash_is_link(firefox: &Firefox) -> Result<bool> {
    firefox
        .script(
            "return document.querySelector('[data-testid=\"withdraw-txid\"]').tagName === 'A';",
            json!([]),
        )
        .await?
        .as_bool()
        .context("Whether the transaction hash is a link is no boolean")
}

async fn wait_for_step(firefox: &Firefox) -> Result<()> {
    firefox
        .wait_until(
            "the Withdraw screen to show a step",
            STEP,
            "return !!document.querySelector('[data-testid=\"withdraw-step\"]');",
            json!([]),
        )
        .await?;
    Ok(())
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

async fn value(firefox: &Firefox, test_id: &str) -> Result<String> {
    let value = firefox
        .script(
            "const field = document.querySelector(`[data-testid=\"${arguments[0]}\"]`);
             return field.value ?? field.textContent;",
            json!([test_id]),
        )
        .await?;
    Ok(value
        .as_str()
        .with_context(|| format!("The value of {test_id} is no string"))?
        .to_owned())
}

async fn shown_amount(firefox: &Firefox, test_id: &str) -> Result<bitcoin::Amount> {
    let shown = value(firefox, test_id).await?;
    bitcoin::Amount::from_str_in(&shown, bitcoin::Denomination::Bitcoin)
        .with_context(|| format!("{test_id} shows {shown:?}, which is no amount"))
}
