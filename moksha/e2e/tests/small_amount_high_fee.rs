#![recursion_limit = "256"]

use anyhow::{Context, Result, ensure};
use moksha_e2e::firefox::Firefox;
use moksha_e2e::{Fault, HttpProxy, Matcher, Rule, Run, steps};
use serde_json::{Value, json};
use std::time::Duration;
use swap_env::env;

const FEE_RATE: f64 = 264.0;
const ENTERED: bitcoin::Amount = bitcoin::Amount::from_sat(20_000);
const BALANCE: bitcoin::Amount = bitcoin::Amount::from_sat(1_000_000);
const STEP: Duration = Duration::from_secs(180);

#[tokio::test]
async fn small_amount_high_fee() {
    swap_test_harness::setup_test(env::Regtest, None, None, |ctx| async move {
        let proxy = HttpProxy::start(ctx.esplora_url()).await?;
        proxy.set_rules(vec![Rule::new(
            Matcher::method("GET").with_path("/fee-estimates"),
            Fault::Json {
                body: fee_estimates(FEE_RATE),
            },
        )]);

        let run = Run::start(
            "small_amount_high_fee",
            &ctx.maker_websocket_multiaddr(),
            proxy.url(),
            &ctx.monerod_url(),
        )
        .await?;
        let (firefox, tabs) = (&run.firefox, &run.tabs);
        steps::create_wallet(firefox, tabs).await?;

        firefox.switch_to(&tabs.wallet).await?;
        firefox
            .script("location.hash = 'settings/swap';", json!([]))
            .await?;
        firefox
            .wait_until(
                "on-chain backup to be on",
                STEP,
                "const toggle = document.querySelector('[data-testid=\"on-chain-backup\"] input');
                 return !!toggle && toggle.checked;",
                json!([]),
            )
            .await?;
        firefox.screenshot("on-chain-backup-on").await?;
        firefox.script("location.hash = '';", json!([])).await?;

        let address = steps::receive_address(firefox, tabs).await?;
        ctx.fund_bitcoin(&address, BALANCE)
            .await
            .context("Could not fund the receive address")?;
        steps::wait_for_balance(firefox, tabs, BALANCE..=BALANCE).await?;
        ensure!(
            proxy
                .journal()
                .iter()
                .any(|request| request.fault_applied.as_deref() == Some("Json")),
            "The wallet never asked the proxy for fee estimates"
        );

        steps::wait_for_widget_form(firefox, tabs).await?;
        if firefox.present("swap-tutorial-skip").await? {
            firefox.click("swap-tutorial-skip", STEP).await?;
        }
        firefox
            .fill("swap-sats", &format!("{:.8}", ENTERED.to_btc()), STEP)
            .await?;

        let before_start = firefox
            .wait_until(
                "the widget to refuse the entered amount",
                STEP,
                "const widget = document.querySelector('[data-testid=\"swap-widget\"]');
                 const input = document.querySelector('[data-testid=\"swap-sats\"]');
                 // The form shows a refusal once it stood, and keeps the
                 // one before it until then. Take the text that stays.
                 const refusal = widget?.querySelector('[data-testid=\"swap-amount-message\"]')?.textContent;
                 const settled =
                   refusal &&
                   input?.value === arguments[0] &&
                   input.getAttribute('aria-invalid') === 'true' &&
                   // The expandable engine error. It shows while the
                   // estimate of the minimum amount is still on its way.
                   !widget.querySelector('details');
                 if (!settled || window.refusalSeen?.text !== refusal) {
                   window.refusalSeen = settled ? { text: refusal, at: Date.now() } : null;
                   return false;
                 }
                 // Longer than two of the form's waits, one after the other.
                 if (Date.now() - window.refusalSeen.at < 1500) return false;
                 window.refusalSeen = null;
                 return widget.innerText.trim();",
                json!([format!("{:.8}", ENTERED.to_btc())]),
            )
            .await?;
        let before_start = before_start.as_str().context("The widget text is not a string")?;
        save_text(firefox, "widget-estimate-failed.txt", before_start).await?;
        ensure!(
            actionable(before_start),
            "The amount field does not explain the fee problem: {before_start:?}"
        );

        firefox.press("swap-start", STEP).await?;
        let notice = firefox
            .wait_until(
                "the small-amount start notice",
                STEP,
                "const alert = document.querySelector('.MuiPopover-root .MuiAlert-root');
                 return alert?.innerText.trim() || false;",
                json!([]),
            )
            .await?;
        let notice = notice.as_str().context("The start notice is not a string")?;
        firefox.screenshot("small-amount-high-fee-widget").await?;
        save_text(
            firefox,
            "widget-start-notice.txt",
            &format!("{before_start}\n\nStart notice:\n{notice}"),
        )
        .await?;
        ensure!(
            firefox.find_tab(steps::PROMPT_PAGE).await?.is_none(),
            "The extension opened swap setup for an amount that cannot pay its fees"
        );

        firefox.switch_to(&tabs.wallet).await?;
        firefox.screenshot("small-amount-high-fee-wallet").await?;
        let wallet = firefox.script("return document.body.innerText;", json!([])).await?;
        let wallet = wallet.as_str().context("The wallet text is not a string")?;
        save_text(firefox, "wallet.txt", wallet).await?;

        let logs = firefox
            .wait_until(
                "the extension log to name the fee-budget failure",
                STEP,
                "return (async () => {
                     const stored = await browser.storage.local.get(null);
                     const keys = Object.keys(stored)
                         .filter((key) => /^moksha:logs:\\d+$/.test(key))
                         .sort((a, b) => Number(a.split(':').at(-1)) - Number(b.split(':').at(-1)));
                     const logs = keys.flatMap((key) => stored[key]).join('\\n');
                     return logs.includes(arguments[0]) ? logs : false;
                 })();",
                json!(["The estimated fees exceed the entered amount"]),
            )
            .await?;
        let logs = logs.as_str().context("The extension log is not a string")?;
        save_text(firefox, "extension.log", logs).await?;

        println!("Widget start notice: {notice}\nWallet tab:\n{wallet}");
        ensure!(
            actionable(notice),
            "The start notice does not explain the fee problem or how to choose a fundable amount: {notice:?}"
        );

        Ok(())
    })
    .await;
}

fn actionable(notice: &str) -> bool {
    let notice = notice.to_lowercase();
    let names_problem =
        notice.contains("fee") && (notice.contains("too small") || notice.contains("exceed"));
    let gives_remedy = ["minimum", "at least", "increase", "larger"]
        .iter()
        .any(|remedy| notice.contains(remedy));
    names_problem && gives_remedy
}

fn fee_estimates(rate: f64) -> String {
    let targets = (1..=25).chain([144, 504, 1008]);
    let map: serde_json::Map<String, Value> = targets
        .map(|target| (target.to_string(), json!(rate)))
        .collect();
    Value::Object(map).to_string()
}

async fn save_text(firefox: &Firefox, name: &str, text: &str) -> Result<()> {
    let file = firefox.output().join(name);
    tokio::fs::write(&file, text)
        .await
        .with_context(|| format!("Could not write {}", file.display()))
}
