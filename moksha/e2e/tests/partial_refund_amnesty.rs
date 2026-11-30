#![recursion_limit = "256"]

use anyhow::{Context, Result, ensure};
use moksha_e2e::firefox::Firefox;
use moksha_e2e::steps::Tabs;
use moksha_e2e::{Run, steps};
use rust_decimal::Decimal;
use rust_decimal::prelude::ToPrimitive;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::time::Duration;
use swap::asb::FixedRate;
use swap::protocol::alice::{self, AliceState};
use swap_env::config::RefundPolicy;
use swap_env::env;
use swap_test_harness::alice_run_until::is_xmr_lock_transaction_sent;

const REFUND: Duration = Duration::from_secs(900);

const SHOWN: Duration = Duration::from_secs(30);

const APOLLO: Duration = Duration::from_secs(60);

const DEPOSIT_PERCENT: i64 = 5;

#[tokio::test]
async fn partial_refund_amnesty() {
    let refund_policy = RefundPolicy {
        anti_spam_deposit_ratio: Decimal::new(DEPOSIT_PERCENT, 2),
        always_withhold_deposit: false,
    };

    swap_test_harness::setup_test(
        env::Regtest,
        None,
        Some(refund_policy),
        |mut ctx| async move {
            let run = Run::start(
                "partial_refund_amnesty",
                &ctx.maker_websocket_multiaddr(),
                &ctx.esplora_url(),
                &ctx.monerod_url(),
            )
            .await?;
            let (firefox, tabs) = (&run.firefox, &run.tabs);
            steps::create_wallet(firefox, tabs).await?;

            let btc = ctx.btc_amount();
            let funding = btc * 10;
            run.deposit(&ctx, btc, funding).await?;
            steps::wait_for_offer(firefox, tabs).await?;
            let terms = firefox.text("lock-bitcoin-notes", SHOWN).await?;
            for term in [
                format!("Refund of {}% if the swap fails", 100 - DEPOSIT_PERCENT),
                format!("{DEPOSIT_PERCENT}% anti-spam deposit"),
            ] {
                ensure!(
                    terms.contains(&term),
                    "The final offer does not say {term:?}: {terms:?}"
                );
            }
            steps::approve_lock(firefox, tabs).await?;
            let swap = ctx.alice_next_swap().await;

            let (alice, ()) = tokio::try_join!(
                async {
                    alice::run_until(swap, is_xmr_lock_transaction_sent, FixedRate::default()).await
                },
                steps::wait_for_result(firefox, tabs, "Refunded", REFUND),
            )?;

            ensure!(
                matches!(alice, AliceState::XmrLockTransactionSent { .. }),
                "Alice was meant to stop after her Monero lock, but is {alice}"
            );
            ctx.assert_bob_received_no_xmr().await;
            wait_for_amnesty_pane(firefox, tabs).await?;

            let activity = wait_for_activity(firefox, tabs).await?;
            let lock = activity.row("Bitcoin locked for a swap")?;
            let partial_refund_row = activity.row("Swap partly refunded")?;
            let amnesty_row = activity.row("Swap amnesty received")?;
            let partial_refund = partial_refund_row.credit()?;
            let amnesty = amnesty_row.credit()?;

            let esplora = ctx.esplora_url();
            let partial_refund_tx = transaction(&esplora, &partial_refund_row.txid).await?;
            let cancel = spent_transaction(&partial_refund_tx)?;
            let cancel_tx = transaction(&esplora, &cancel).await?;
            ensure!(
                spent_transaction(&cancel_tx)? == lock.txid,
                "The cancel transaction {cancel} does not spend the lock {}",
                lock.txid
            );
            let locked = spent_value(&cancel_tx)?;
            let amnesty_fee = fee(&transaction(&esplora, &amnesty_row.txid).await?)?;

            let deposit = deposit_of(locked)?;
            ensure!(
                amnesty + amnesty_fee == deposit,
                "The amnesty gives back {amnesty} and pays {amnesty_fee} in fees, but the deposit \
                 of {locked} is {deposit}"
            );
            let refunded = locked - fee(&cancel_tx)? - fee(&partial_refund_tx)? - amnesty_fee;
            ensure!(
                partial_refund + amnesty == refunded,
                "The partial refund gives back {partial_refund} and the amnesty {amnesty}, but the \
                 lock of {locked} less the fees of the refund is {refunded}"
            );

            wait_for_apollo(&esplora, &lock.txid).await?;
            let fees = fees_from(&esplora, &lock.txid).await?;
            steps::wait_for_balance(firefox, tabs, funding - fees..=funding - fees).await?;

            Ok(())
        },
    )
    .await;
}

async fn wait_for_amnesty_pane(firefox: &Firefox, tabs: &Tabs) -> Result<()> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox
        .wait_until(
            "the swap card to say that the amnesty refunded all the Bitcoin",
            SHOWN,
            "document.querySelector('[data-testid^=\"swap-expand-\"]')?.click();
             const pane = document.querySelector('[data-testid^=\"swap-pane-\"]');
             return !!pane && !pane.hidden
                 && pane.innerText.includes('All your Bitcoin have been refunded')
                 && pane.innerText.includes('Remaining Refund Transaction');",
            json!([]),
        )
        .await?;
    firefox.screenshot("amnesty").await
}

#[derive(Debug)]
struct Activity(Vec<Row>);

#[derive(Debug)]
struct Row {
    txid: String,
    text: String,
    amount: bitcoin::SignedAmount,
}

impl Activity {
    fn row(&self, title: &str) -> Result<&Row> {
        let mut rows = self.0.iter().filter(|row| row.text.contains(title));
        let (Some(row), None) = (rows.next(), rows.next()) else {
            anyhow::bail!("The activity has no single row {title:?}: {:?}", self.0);
        };
        Ok(row)
    }
}

impl Row {
    fn credit(&self) -> Result<bitcoin::Amount> {
        ensure!(
            self.amount.is_positive(),
            "The row of {} is no credit: {self:?}",
            self.txid
        );
        Ok(self.amount.unsigned_abs())
    }
}

async fn wait_for_activity(firefox: &Firefox, tabs: &Tabs) -> Result<Activity> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox
        .script("location.hash = 'wallet';", json!([]))
        .await?;

    let rows = firefox
        .wait_until(
            "the activity to show the amnesty",
            SHOWN,
            "const rows = [];
             for (const row of document.querySelectorAll('[data-testid^=\"wallet-activity-\"]')) {
                 const txid = row.dataset.testid.match(/^wallet-activity-([0-9a-f]{64})$/)?.[1];
                 if (!txid) continue;
                 row.scrollIntoView({ block: 'center' });
                 const amount = row.querySelector('[data-testid=\"wallet-activity-amount\"]');
                 rows.push({ txid, text: row.innerText, amount: amount?.innerText.trim() });
             }
             return rows.some((row) => row.text.includes(arguments[0])) && rows;",
            json!(["Swap amnesty received"]),
        )
        .await?;
    firefox.screenshot("activity").await?;

    let rows = rows
        .as_array()
        .context("The activity rows are not an array")?
        .iter()
        .map(|row| {
            let txid = row["txid"]
                .as_str()
                .context("A row has no transaction id")?;
            let text = row["text"]
                .as_str()
                .with_context(|| format!("The row of {txid} has no text"))?;
            let shown = row["amount"]
                .as_str()
                .with_context(|| format!("The row of {txid} shows no amount"))?;
            let amount = shown
                .strip_suffix(" BTC")
                .with_context(|| format!("The row of {txid} shows {shown:?}, which is no BTC"))?;
            let amount = if let Some(amount) = amount.strip_prefix('+') {
                amount.to_owned()
            } else if let Some(amount) = amount.strip_prefix('−') {
                format!("-{amount}")
            } else {
                anyhow::bail!("The row of {txid} shows {shown:?}, which has no sign");
            };
            Ok(Row {
                txid: txid.to_owned(),
                text: text.to_owned(),
                amount: bitcoin::SignedAmount::from_str_in(&amount, bitcoin::Denomination::Bitcoin)
                    .with_context(|| format!("The row of {txid} shows {shown:?}"))?,
            })
        })
        .collect::<Result<_>>()?;
    Ok(Activity(rows))
}

fn deposit_of(locked: bitcoin::Amount) -> Result<bitcoin::Amount> {
    let sats = Decimal::from(locked.to_sat()) * Decimal::new(DEPOSIT_PERCENT, 2);
    let sats = sats
        .floor()
        .to_u64()
        .with_context(|| format!("The deposit of {locked} is no amount of satoshi"))?;
    Ok(bitcoin::Amount::from_sat(sats))
}

async fn transaction(esplora: &str, txid: &str) -> Result<Value> {
    reqwest::get(format!("{esplora}/tx/{txid}"))
        .await
        .with_context(|| format!("Could not ask electrs about {txid}"))?
        .json()
        .await
        .with_context(|| format!("electrs answered with something other than JSON for {txid}"))
}

fn fee(transaction: &Value) -> Result<bitcoin::Amount> {
    transaction["fee"]
        .as_u64()
        .map(bitcoin::Amount::from_sat)
        .with_context(|| format!("electrs gave no fee for {}", transaction["txid"]))
}

fn only_input(transaction: &Value) -> Result<&Value> {
    let inputs = transaction["vin"]
        .as_array()
        .with_context(|| format!("electrs gave no vin for {}", transaction["txid"]))?;
    let [input] = inputs.as_slice() else {
        anyhow::bail!(
            "{} has {} inputs rather than one",
            transaction["txid"],
            inputs.len()
        );
    };
    Ok(input)
}

fn spent_transaction(transaction: &Value) -> Result<String> {
    only_input(transaction)?["txid"]
        .as_str()
        .map(str::to_owned)
        .with_context(|| format!("electrs gave no spent txid for {}", transaction["txid"]))
}

fn spent_value(transaction: &Value) -> Result<bitcoin::Amount> {
    only_input(transaction)?["prevout"]["value"]
        .as_u64()
        .map(bitcoin::Amount::from_sat)
        .with_context(|| format!("electrs gave no spent value for {}", transaction["txid"]))
}

async fn wait_for_apollo(esplora: &str, txid: &str) -> Result<()> {
    let deadline = tokio::time::Instant::now() + APOLLO;
    loop {
        for spender in spenders(esplora, txid).await? {
            let spending = transaction(esplora, &spender).await?;
            let outputs = spending["vout"]
                .as_array()
                .with_context(|| format!("electrs gave no vout for {spender}"))?;
            if outputs
                .iter()
                .any(|output| output["scriptpubkey_type"] == "op_return")
            {
                return Ok(());
            }
        }

        ensure!(
            tokio::time::Instant::now() < deadline,
            "No Apollo backup spent from the lock {txid} within {APOLLO:?} of the amnesty"
        );
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}

async fn fees_from(esplora: &str, txid: &str) -> Result<bitcoin::Amount> {
    let mut fees = bitcoin::Amount::ZERO;
    let mut seen = BTreeSet::new();
    let mut next = vec![txid.to_owned()];
    while let Some(txid) = next.pop() {
        if !seen.insert(txid.clone()) {
            continue;
        }
        fees += fee(&transaction(esplora, &txid).await?)?;
        next.extend(spenders(esplora, &txid).await?);
    }
    Ok(fees)
}

async fn spenders(esplora: &str, txid: &str) -> Result<Vec<String>> {
    let outspends: Value = reqwest::get(format!("{esplora}/tx/{txid}/outspends"))
        .await
        .with_context(|| format!("Could not ask electrs what spends {txid}"))?
        .json()
        .await
        .with_context(|| {
            format!("electrs answered with something other than JSON for the spends of {txid}")
        })?;

    let mut spenders = Vec::new();
    for outspend in outspends
        .as_array()
        .with_context(|| format!("electrs gave no outspends for {txid}"))?
    {
        let spent = outspend["spent"]
            .as_bool()
            .with_context(|| format!("electrs gave no spent flag for an output of {txid}"))?;
        if !spent {
            continue;
        }
        spenders.push(
            outspend["txid"]
                .as_str()
                .with_context(|| format!("electrs gave no txid for a spend of {txid}"))?
                .to_owned(),
        );
    }
    Ok(spenders)
}
