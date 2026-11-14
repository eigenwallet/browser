use anyhow::{Context, Result, ensure};
use moksha_e2e::firefox::Firefox;
use moksha_e2e::steps::Tabs;
use moksha_e2e::{Run, steps};
use serde_json::{Value, json};
use std::time::Duration;
use swap_env::env;

const ADDRESS: Duration = Duration::from_secs(30);

const ACTIVITY: Duration = Duration::from_secs(30);

#[tokio::test]
async fn wallet_receive() {
    swap_test_harness::setup_test(env::Regtest, None, None, |ctx| async move {
        let run = Run::start(
            "wallet_receive",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        let (firefox, tabs) = (&run.firefox, &run.tabs);
        steps::create_wallet(firefox, tabs).await?;

        let address = receive_address(firefox, tabs).await?;
        let funding = ctx.btc_amount();
        ctx.fund_bitcoin(&address, funding)
            .await
            .context("Could not fund the receive address")?;

        steps::wait_for_balance(firefox, tabs, funding..=funding).await?;
        let activity = wait_for_activity(firefox, tabs).await?;
        let [received] = activity.as_slice() else {
            anyhow::bail!("The activity shows {activity:?} rather than one transaction");
        };
        ensure!(
            received.amount == funding,
            "The activity shows {} for a payment of {funding}",
            received.amount
        );

        let paid = paid_to(&ctx.esplora_url(), &received.txid, &address).await?;
        ensure!(
            paid == funding,
            "Transaction {} pays {paid} to {address} rather than {funding}",
            received.txid
        );

        Ok(())
    })
    .await;
}

#[derive(Debug)]
struct Received {
    txid: String,
    amount: bitcoin::Amount,
}

async fn receive_address(firefox: &Firefox, tabs: &Tabs) -> Result<String> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox
        .script("location.hash = 'wallet';", json!([]))
        .await?;

    let address = firefox
        .wait_until(
            "the Wallet page to show a regtest address",
            ADDRESS,
            "const pane = document.querySelector('[data-testid=\"wallet-pane\"]');
             return pane?.innerText.split(/\\s+/).find((word) => word.startsWith('bcrt1')) || false;",
            json!([]),
        )
        .await?;
    firefox.screenshot("receive-address").await?;

    Ok(address
        .as_str()
        .context("The receive address is not a string")?
        .to_owned())
}

async fn wait_for_activity(firefox: &Firefox, tabs: &Tabs) -> Result<Vec<Received>> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox
        .script("location.hash = 'wallet';", json!([]))
        .await?;

    let rows = firefox
        .wait_until(
            "the activity to show a transaction",
            ACTIVITY,
            "const rows = [];
             for (const row of document.querySelectorAll('[data-testid^=\"wallet-activity-\"]')) {
                 const txid = row.dataset.testid.match(/^wallet-activity-([0-9a-f]{64})$/)?.[1];
                 if (!txid) continue;
                 row.scrollIntoView({ block: 'center' });
                 const amount = row.querySelector('[data-testid=\"wallet-activity-amount\"]');
                 rows.push({ txid, amount: amount?.innerText.trim() });
             }
             return rows.length > 0 && rows;",
            json!([]),
        )
        .await?;
    firefox.screenshot("activity").await?;

    rows.as_array()
        .context("The activity rows are not an array")?
        .iter()
        .map(|row| {
            let txid = row["txid"]
                .as_str()
                .context("A row has no transaction id")?;
            let shown = row["amount"]
                .as_str()
                .with_context(|| format!("The row of {txid} shows no amount"))?;
            let amount = shown
                .strip_prefix('+')
                .and_then(|amount| amount.strip_suffix(" BTC"))
                .with_context(|| {
                    format!("The row of {txid} shows {shown:?}, which is no credit")
                })?;
            Ok(Received {
                txid: txid.to_owned(),
                amount: bitcoin::Amount::from_str_in(amount, bitcoin::Denomination::Bitcoin)
                    .with_context(|| format!("The row of {txid} shows {shown:?}"))?,
            })
        })
        .collect()
}

async fn paid_to(esplora: &str, txid: &str, address: &str) -> Result<bitcoin::Amount> {
    let transaction: Value = reqwest::get(format!("{esplora}/tx/{txid}"))
        .await
        .with_context(|| format!("Could not ask electrs about {txid}"))?
        .json()
        .await
        .with_context(|| format!("electrs answered with something other than JSON for {txid}"))?;
    let outputs = transaction["vout"]
        .as_array()
        .with_context(|| format!("electrs gave no vout for {txid}"))?;

    let mut paid = 0;
    for output in outputs {
        if output["scriptpubkey_address"].as_str() != Some(address) {
            continue;
        }
        paid += output["value"]
            .as_u64()
            .with_context(|| format!("electrs gave no value for an output of {txid}"))?;
    }
    Ok(bitcoin::Amount::from_sat(paid))
}
