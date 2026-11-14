use crate::firefox::Firefox;
use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use std::ops::RangeInclusive;
use std::time::Duration;

const STEP: Duration = Duration::from_secs(180);

const BALANCE_SYNC: Duration = Duration::from_secs(20);

pub struct Tabs {
    pub site: String,
    pub wallet: String,
}

pub async fn connect(firefox: &Firefox, site: &str) -> Result<Tabs> {
    firefox.navigate(site).await?;
    let site_tab = firefox.current_tab().await?;
    firefox.screenshot("site-opened").await?;

    firefox.press("extension-action-open-wallet", STEP).await?;
    let wallet = wait_for_wallet_tab(firefox).await?;
    firefox.screenshot("wallet-opened").await?;

    Ok(Tabs {
        site: site_tab,
        wallet,
    })
}

pub async fn use_backends(
    firefox: &Firefox,
    tabs: &Tabs,
    esplora: &str,
    monerod: &str,
) -> Result<()> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox
        .script("location.hash = 'settings';", json!([]))
        .await?;
    firefox.fill("esplora-url", esplora, STEP).await?;
    firefox.fill("xmr-node", monerod, STEP).await?;
    firefox.screenshot("settings").await?;
    restart_engine(firefox).await?;
    firefox.script("location.hash = '';", json!([])).await?;
    Ok(())
}

async fn restart_engine(firefox: &Firefox) -> Result<()> {
    firefox
        .script(
            "document.documentElement.dataset.restarting = 'true';",
            json!([]),
        )
        .await?;
    firefox.click("extension-engine-restart", STEP).await?;

    let deadline = tokio::time::Instant::now() + STEP;
    loop {
        let reloaded = firefox
            .script(
                "return !document.documentElement.dataset.restarting
                     && !!document.querySelector('[data-testid=\"browser-app\"]');",
                json!([]),
            )
            .await;
        if matches!(reloaded, Ok(Value::Bool(true))) {
            return Ok(());
        }
        if tokio::time::Instant::now() >= deadline {
            firefox.screenshot("timeout").await?;
            bail!("The wallet tab did not come back after the engine restart");
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

pub async fn reopen_wallet(firefox: &Firefox, tabs: &mut Tabs) -> Result<()> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox.close_tab().await?;

    firefox.switch_to(&tabs.site).await?;
    firefox.screenshot("wallet-closed").await?;
    firefox.click("extension-notice", STEP).await?;
    firefox.press("extension-notice-open-wallet", STEP).await?;

    tabs.wallet = wait_for_wallet_tab(firefox).await?;
    firefox.screenshot("wallet-reopened").await
}

async fn wait_for_wallet_tab(firefox: &Firefox) -> Result<String> {
    let deadline = tokio::time::Instant::now() + STEP;
    let wallet = loop {
        if let Some(wallet) = firefox.find_tab("/index.html").await? {
            break wallet;
        }
        if tokio::time::Instant::now() >= deadline {
            bail!("The extension never opened a wallet tab");
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    };

    firefox.switch_to(&wallet).await?;
    firefox
        .wait_until(
            "the wallet tab to load",
            STEP,
            "return !!document.querySelector('[data-testid=\"browser-app\"]');",
            json!([]),
        )
        .await?;
    Ok(wallet)
}

pub async fn create_wallet(firefox: &Firefox, tabs: &Tabs) -> Result<()> {
    choose_setup_route(firefox, tabs, "setup-new-seed").await?;
    firefox
        .wait_until(
            "the recovery phrase to be acknowledgeable",
            STEP,
            "const confirm = document.querySelector('[data-testid=\"setup-screen-backup\"] input[type=checkbox]');
             const next = document.querySelector('[data-testid=\"setup-backup-continue\"]');
             if (!confirm || !next) return false;
             if (!confirm.checked) confirm.click();
             if (next.disabled) return false;
             next.click();
             return true;",
            json!([]),
        )
        .await?;
    wait_for_wallet(firefox, "wallet-created").await
}

pub async fn restore_wallet(firefox: &Firefox, tabs: &Tabs, phrase: &str) -> Result<()> {
    choose_setup_route(firefox, tabs, "setup-existing-seed").await?;
    firefox.fill("setup-seed-input", phrase, STEP).await?;
    firefox.screenshot("recovery-phrase").await?;
    firefox.click("setup-choose-continue", STEP).await?;
    wait_for_wallet(firefox, "wallet-restored").await
}

async fn choose_setup_route(firefox: &Firefox, tabs: &Tabs, route: &str) -> Result<()> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox.click(route, STEP).await?;
    firefox.click("setup-route-continue", STEP).await
}

async fn wait_for_wallet(firefox: &Firefox, screenshot: &str) -> Result<()> {
    firefox
        .wait_until(
            "the wallet to open",
            STEP,
            "return !!document.querySelector('[data-testid=\"extension-dashboard\"]');",
            json!([]),
        )
        .await?;
    firefox.screenshot(screenshot).await
}

pub async fn wait_for_balance(
    firefox: &Firefox,
    tabs: &Tabs,
    expected: RangeInclusive<bitcoin::Amount>,
) -> Result<bitcoin::Amount> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox
        .script("location.hash = 'wallet';", json!([]))
        .await?;

    let deadline = tokio::time::Instant::now() + STEP;
    let mut shown = None;
    loop {
        firefox.click("wallet-sync", STEP).await?;

        let synced = tokio::time::Instant::now() + BALANCE_SYNC;
        while tokio::time::Instant::now() < synced {
            shown = bitcoin_balance(firefox).await?;
            if let Some(balance) = shown
                && expected.contains(&balance)
            {
                firefox.screenshot("balance").await?;
                firefox.script("location.hash = '';", json!([])).await?;
                return Ok(balance);
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }

        if tokio::time::Instant::now() >= deadline {
            firefox.screenshot("timeout").await?;
            bail!(
                "Timed out after {STEP:?} waiting for a Bitcoin balance in {expected:?}; the wallet shows {shown:?}"
            );
        }
    }
}

async fn bitcoin_balance(firefox: &Firefox) -> Result<Option<bitcoin::Amount>> {
    let sats = firefox
        .script(
            "const balance = document.querySelector('[data-testid=\"bitcoin-balance\"]');
             if (!balance || balance.querySelector('.MuiCircularProgress-root')) return null;
             const amount = balance.innerText.match(/([0-9.]+)\\s*BTC/);
             return amount ? Math.round(parseFloat(amount[1]) * 1e8) : null;",
            json!([]),
        )
        .await?;
    Ok(sats.as_u64().map(bitcoin::Amount::from_sat))
}

pub async fn request_swap(
    firefox: &Firefox,
    tabs: &Tabs,
    btc: bitcoin::Amount,
    monero_address: &str,
) -> Result<String> {
    start_on_site(firefox, tabs, btc).await?;
    enter_addresses(firefox, tabs, monero_address).await?;

    let shown = firefox.text("swap-deposit-address", STEP).await?;
    firefox.screenshot("deposit").await?;

    shown
        .split_whitespace()
        .find(|word| word.starts_with("bcrt1"))
        .map(str::to_owned)
        .with_context(|| format!("The deposit page shows no regtest address: {shown:?}"))
}

pub async fn request_funded_swap(
    firefox: &Firefox,
    tabs: &Tabs,
    btc: bitcoin::Amount,
    monero_address: &str,
) -> Result<()> {
    start_on_site(firefox, tabs, btc).await?;
    enter_addresses(firefox, tabs, monero_address).await
}

pub async fn decline_request(firefox: &Firefox, tabs: &Tabs, btc: bitcoin::Amount) -> Result<()> {
    start_on_site(firefox, tabs, btc).await?;
    firefox.switch_to(&tabs.wallet).await?;
    firefox.click("swap-addresses-cancel", STEP).await?;
    firefox.screenshot("declined").await
}

async fn start_on_site(firefox: &Firefox, tabs: &Tabs, btc: bitcoin::Amount) -> Result<()> {
    fill_swap_form(firefox, tabs, btc).await?;
    press_start_until(firefox, "swap-open-approval").await
}

async fn enter_addresses(firefox: &Firefox, tabs: &Tabs, monero_address: &str) -> Result<()> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox
        .fill("swap-addresses-monero", monero_address, STEP)
        .await?;
    firefox.screenshot("addresses").await?;
    firefox.click("swap-addresses-continue", STEP).await
}

async fn press_start_until(firefox: &Firefox, next: &str) -> Result<()> {
    firefox
        .wait_until(
            &format!("the start button to lead to {next}"),
            STEP,
            "if (document.querySelector(`[data-testid=\"${arguments[0]}\"]`)) return true;
             document.querySelector('[data-testid=\"swap-start\"]')?.click();
             return false;",
            json!([next]),
        )
        .await?;
    Ok(())
}

async fn fill_swap_form(firefox: &Firefox, tabs: &Tabs, btc: bitcoin::Amount) -> Result<()> {
    firefox.switch_to(&tabs.site).await?;
    firefox
        .wait_until(
            "the site to connect to the wallet",
            STEP,
            "return !!document.querySelector('[data-testid=\"swap-sats\"]');",
            json!([]),
        )
        .await?;

    if firefox.present("swap-tutorial-skip").await? {
        firefox.click("swap-tutorial-skip", STEP).await?;
    }

    firefox
        .fill("swap-sats", &format!("{:.8}", btc.to_btc()), STEP)
        .await?;
    firefox.screenshot("swap-requested").await
}

pub async fn sync_deposit(firefox: &Firefox, tabs: &Tabs) -> Result<()> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox.click("swap-deposit-sync", STEP).await
}

pub async fn wait_for_offer(firefox: &Firefox, tabs: &Tabs) -> Result<()> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox
        .wait_until(
            "the maker's final offer",
            STEP,
            "return !!document.querySelector('[data-testid=\"lock-bitcoin-confirm\"]');",
            json!([]),
        )
        .await?;
    firefox.screenshot("offer").await?;
    Ok(())
}

pub async fn setup_failure(firefox: &Firefox, tab: &str) -> Result<String> {
    firefox.switch_to(tab).await?;
    let shown = firefox.text("swap-setup-failure-dialog", STEP).await?;
    firefox.screenshot("setup-failed").await?;
    Ok(shown)
}

pub async fn approve_lock(firefox: &Firefox, tabs: &Tabs) -> Result<()> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox.click("lock-bitcoin-confirm", STEP).await?;
    firefox.screenshot("approved").await?;
    Ok(())
}

pub async fn wait_for_result(
    firefox: &Firefox,
    tabs: &Tabs,
    label: &str,
    timeout: Duration,
) -> Result<()> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox
        .wait_until(
            &format!("the swap to be {label}"),
            timeout,
            "return [...document.querySelectorAll('[data-testid=\"swap-result-chip\"]')]
                 .some((chip) => chip.innerText.trim() === arguments[0]);",
            json!([label]),
        )
        .await?;
    firefox.screenshot("result").await?;
    Ok(())
}

pub async fn wait_until_spent(esplora: &str, address: &str, timeout: Duration) -> Result<()> {
    let url = format!("{esplora}/address/{address}");
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        let stats: Value = reqwest::get(&url)
            .await
            .with_context(|| format!("Could not ask electrs about {address}"))?
            .json()
            .await
            .with_context(|| {
                format!("electrs answered with something other than JSON for {address}")
            })?;
        let mut spent = 0;
        for part in ["chain_stats", "mempool_stats"] {
            spent += stats[part]["spent_txo_count"]
                .as_u64()
                .with_context(|| format!("electrs gave no {part}.spent_txo_count for {address}"))?;
        }
        if spent > 0 {
            return Ok(());
        }

        anyhow::ensure!(
            tokio::time::Instant::now() < deadline,
            "Nothing spent the deposit at {address} within {timeout:?} of the approval"
        );
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}
