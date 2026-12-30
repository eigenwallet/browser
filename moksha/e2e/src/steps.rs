use crate::firefox::Firefox;
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::ops::RangeInclusive;
use std::path::{Path, PathBuf};
use std::time::Duration;

const STEP: Duration = Duration::from_secs(180);

const BALANCE_SYNC: Duration = Duration::from_secs(20);

const TOOLBAR_ANSWER: Duration = Duration::from_secs(10);

const START_ANSWER: Duration = Duration::from_secs(2);

pub struct Tabs {
    pub site: String,
    pub wallet: String,
}

pub async fn connect(firefox: &Firefox, site: &str) -> Result<Tabs> {
    firefox.navigate(site).await?;
    let site_tab = firefox.current_tab().await?;
    firefox.screenshot("site-opened").await?;

    firefox.enter_widget(STEP).await?;
    firefox.press("widget-open-wallet", STEP).await?;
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
        .script("location.hash = 'settings/bitcoin';", json!([]))
        .await?;
    set_url_list(firefox, "esplora-url", &[esplora]).await?;
    firefox
        .script("location.hash = 'settings/monero';", json!([]))
        .await?;
    set_url_list(firefox, "xmr-node", &[monerod]).await?;
    firefox.screenshot("settings").await?;
    restart_engine(firefox).await?;
    firefox.script("location.hash = '';", json!([])).await?;
    Ok(())
}

pub async fn turn_off_on_chain_backup(firefox: &Firefox, tabs: &Tabs) -> Result<()> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox
        .script("location.hash = 'settings/swap';", json!([]))
        .await?;
    backup_toggle_off(firefox).await?;
    firefox.screenshot("on-chain-backup-off").await?;
    restart_engine(firefox).await?;
    firefox.script("location.hash = '';", json!([])).await?;
    Ok(())
}

async fn backup_toggle_off(firefox: &Firefox) -> Result<()> {
    firefox
        .wait_until(
            "the on-chain backup to be off",
            STEP,
            "const toggle = document.querySelector('[data-testid=\"on-chain-backup\"] input');
             if (!toggle) return false;
             if (toggle.checked) toggle.click();
             return !toggle.checked;",
            json!([]),
        )
        .await?;
    Ok(())
}

pub async fn keep_swap_data_local(firefox: &Firefox, tabs: &Tabs) -> Result<()> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox
        .script("location.hash = 'settings/sync';", json!([]))
        .await?;
    set_url_list(firefox, "sync-server-urls", &[]).await?;
    firefox
        .script("location.hash = 'settings/swap';", json!([]))
        .await?;
    backup_toggle_off(firefox).await?;
    restart_engine(firefox).await?;

    firefox
        .script("location.hash = 'settings/sync';", json!([]))
        .await?;
    firefox
        .wait_until(
            "Settings to show no sync server",
            STEP,
            "return !!document.querySelector('[data-testid=\"sync-server-urls\"]')
                 && !document.querySelector('[data-testid=\"sync-server-urls-row\"]');",
            json!([]),
        )
        .await?;
    firefox.screenshot("swap-data-local-sync").await?;
    firefox
        .script("location.hash = 'settings/swap';", json!([]))
        .await?;
    firefox
        .wait_until(
            "Settings to show no on-chain backup",
            STEP,
            "const toggle = document.querySelector('[data-testid=\"on-chain-backup\"] input');
             return !!toggle && !toggle.checked;",
            json!([]),
        )
        .await?;
    firefox.screenshot("swap-data-local").await?;
    firefox.script("location.hash = '';", json!([])).await?;
    Ok(())
}

pub async fn restart_engine(firefox: &Firefox) -> Result<()> {
    firefox
        .script("location.hash = 'settings/engine';", json!([]))
        .await?;
    press_and_wait_for_reload(firefox, "extension-engine-restart").await
}

async fn set_url_list(firefox: &Firefox, list: &str, urls: &[&str]) -> Result<()> {
    firefox
        .wait_until(
            &format!("the rows of {list} to be removed"),
            STEP,
            "if (!document.querySelector(`[data-testid=\"${arguments[0]}\"]`)) return false;
             const remove = document.querySelector(`[data-testid=\"${arguments[0]}-remove\"]`);
             if (!remove) return true;
             remove.click();
             return false;",
            json!([list]),
        )
        .await?;
    for url in urls {
        firefox.fill(list, url, STEP).await?;
        firefox.click(&format!("{list}-add"), STEP).await?;
    }
    firefox
        .wait_until(
            &format!("{list} to hold the new URLs"),
            STEP,
            "const shown = [...document.querySelectorAll(`[data-testid=\"${arguments[0]}-row-url\"]`)]
                 .map((url) => url.textContent);
             return JSON.stringify(shown) === JSON.stringify(arguments[1]);",
            json!([list, urls]),
        )
        .await?;
    Ok(())
}

pub async fn press_and_wait_for_reload(firefox: &Firefox, test_id: &str) -> Result<()> {
    mark_page(firefox).await?;
    firefox.click(test_id, STEP).await?;
    wait_for_reload(firefox)
        .await
        .with_context(|| format!("{test_id} did not restart the engine"))
}

async fn mark_page(firefox: &Firefox) -> Result<()> {
    firefox
        .script(
            "document.documentElement.dataset.restarting = 'true';",
            json!([]),
        )
        .await?;
    Ok(())
}

async fn wait_for_reload(firefox: &Firefox) -> Result<()> {
    let deadline = tokio::time::Instant::now() + STEP;
    loop {
        let reloaded = firefox
            .script(
                "return !document.documentElement.dataset.restarting
                     && !!document.querySelector(arguments[0]);",
                json!([APP_READY]),
            )
            .await;
        if matches!(reloaded, Ok(Value::Bool(true))) {
            return Ok(());
        }
        if tokio::time::Instant::now() >= deadline {
            firefox.screenshot("timeout").await?;
            bail!("The wallet tab did not come back after the engine restarted");
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

pub async fn reopen_wallet(firefox: &Firefox, tabs: &mut Tabs) -> Result<()> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox.close_tab().await?;

    firefox.switch_to(&tabs.site).await?;
    firefox.screenshot("wallet-closed").await?;
    tabs.wallet = open_wallet_page(firefox).await?;
    firefox.screenshot("wallet-reopened").await
}

pub async fn restart_browser(firefox: &mut Firefox, site: &str) -> Result<Tabs> {
    firefox.screenshot("before-restart").await?;
    firefox.restart().await?;
    reopen_site_and_wallet(firefox, site).await
}

pub async fn reopen_site_and_wallet(firefox: &Firefox, site: &str) -> Result<Tabs> {
    firefox.navigate(site).await?;
    let site_tab = firefox.current_tab().await?;
    firefox.screenshot("site-after-restart").await?;
    let wallet = open_wallet_page(firefox).await?;
    firefox
        .wait_until(
            "the wallet to show the swap after the restart",
            STEP,
            "return !!document.querySelector('[data-testid=\"swap-cards\"]');",
            json!([]),
        )
        .await?;
    firefox.screenshot("wallet-after-restart").await?;
    Ok(Tabs {
        site: site_tab,
        wallet,
    })
}

pub const PROMPT_PAGE: &str = "/index.html?prompt";

pub async fn switch_to_prompt(firefox: &Firefox) -> Result<String> {
    let deadline = tokio::time::Instant::now() + STEP;
    let prompt = loop {
        if let Some(prompt) = firefox.find_tab(PROMPT_PAGE).await? {
            break prompt;
        }
        if tokio::time::Instant::now() >= deadline {
            bail!("The extension never opened its prompt window");
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    };

    firefox.switch_to(&prompt).await?;
    Ok(prompt)
}

pub async fn wait_for_prompt(firefox: &Firefox, step: &str) -> Result<String> {
    let prompt = switch_to_prompt(firefox).await?;
    firefox
        .wait_until(
            &format!("the prompt window to show {step}"),
            STEP,
            "return !!document.querySelector(`[data-testid=\"${arguments[0]}\"]`);",
            json!([step]),
        )
        .await?;
    firefox.screenshot("prompt").await?;
    Ok(prompt)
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
    wait_for_app(firefox).await?;
    Ok(wallet)
}

const APP_READY: &str = "[data-testid=\"app-status-bar\"]";

async fn wait_for_app(firefox: &Firefox) -> Result<()> {
    firefox
        .wait_until(
            "the wallet page to run",
            STEP,
            "return !!document.querySelector(arguments[0]);",
            json!([APP_READY]),
        )
        .await?;
    Ok(())
}

pub async fn open_wallet_page(firefox: &Firefox) -> Result<String> {
    let deadline = tokio::time::Instant::now() + STEP;
    let mut next_press = tokio::time::Instant::now();
    let wallet = 'found: loop {
        if tokio::time::Instant::now() >= next_press {
            firefox.press_toolbar_button().await?;
            next_press = tokio::time::Instant::now() + TOOLBAR_ANSWER;
        }
        for handle in firefox.tabs().await? {
            firefox.switch_to(&handle).await?;
            let url = firefox.url().await?;
            if url.split('#').next().is_some_and(|page| page.ends_with("/index.html")) {
                break 'found handle;
            }
        }
        if tokio::time::Instant::now() >= deadline {
            bail!("The toolbar button of the extension showed no wallet tab");
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    };

    wait_for_app(firefox).await?;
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

pub async fn create_wallet_with_phrase(firefox: &Firefox, tabs: &Tabs) -> Result<String> {
    choose_setup_route(firefox, tabs, "setup-new-seed").await?;
    let phrase = firefox
        .wait_until(
            "the recovery phrase to be shown",
            STEP,
            "const screen = document.querySelector('[data-testid=\"setup-screen-backup\"]');
             if (!screen) return false;
             screen.querySelector('[data-testid=\"seed-reveal\"]')?.click();
             const words = [...screen.querySelectorAll('[data-testid=\"seed-words\"] li')]
                 .map((word) => word.lastElementChild.innerText.trim());
             if (words.length === 0 || !words.every((word) => /^[a-z]+$/.test(word))) return false;
             return words.join(' ');",
            json!([]),
        )
        .await?;
    firefox.screenshot("recovery-phrase").await?;

    firefox
        .wait_until(
            "the written-down confirmation to be checked",
            STEP,
            "const confirm = document.querySelector('[data-testid=\"setup-screen-backup\"] input[type=checkbox]');
             if (!confirm || confirm.disabled) return false;
             if (!confirm.checked) confirm.click();
             return confirm.checked;",
            json!([]),
        )
        .await?;
    firefox.press("setup-backup-continue", STEP).await?;
    wait_for_wallet(firefox, "wallet-created").await?;

    Ok(phrase
        .as_str()
        .context("The recovery phrase is not a string")?
        .to_owned())
}

pub async fn restore_backup(firefox: &Firefox, tabs: &Tabs, backup: &Path) -> Result<()> {
    choose_setup_route(firefox, tabs, "setup-restore-backup").await?;
    firefox.upload("setup-backup-file", backup, STEP).await?;
    firefox.screenshot("backup-file").await?;
    firefox.click("setup-backup-restore", STEP).await?;
    wait_for_wallet(firefox, "wallet-restored").await
}

pub async fn download_backup(firefox: &Firefox, tabs: &Tabs) -> Result<PathBuf> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox
        .script("location.hash = 'settings/wallet';", json!([]))
        .await?;
    let backup = firefox.download("wallet-backup-download", STEP).await?;
    firefox.screenshot("backup-downloaded").await?;
    firefox.script("location.hash = '';", json!([])).await?;
    Ok(backup)
}

pub async fn restore_wallet(firefox: &Firefox, tabs: &Tabs, phrase: &str) -> Result<()> {
    choose_setup_route(firefox, tabs, "setup-existing-seed").await?;
    firefox.fill("setup-seed-input", phrase, STEP).await?;
    firefox.screenshot("recovery-phrase").await?;
    firefox.click("setup-choose-continue", STEP).await?;
    wait_for_wallet(firefox, "wallet-restored").await
}

pub async fn choose_setup_route(firefox: &Firefox, tabs: &Tabs, route: &str) -> Result<()> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox.click(route, STEP).await?;
    firefox.click("setup-route-continue", STEP).await
}

async fn wait_for_wallet(firefox: &Firefox, screenshot: &str) -> Result<()> {
    firefox
        .wait_until(
            "the wallet to open",
            STEP,
            "return !!document.querySelector(
                 '[data-testid=\"extension-dashboard\"], [data-testid^=\"swap-card-\"]');",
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
        .script("location.hash = 'settings/wallet';", json!([]))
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
    enter_addresses(firefox, monero_address).await?;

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
    enter_addresses(firefox, monero_address).await
}

pub async fn decline_request(firefox: &Firefox, tabs: &Tabs, btc: bitcoin::Amount) -> Result<()> {
    start_on_site(firefox, tabs, btc).await?;
    switch_to_prompt(firefox).await?;
    firefox.click("swap-addresses-cancel", STEP).await?;
    firefox.switch_to(&tabs.wallet).await?;
    firefox.screenshot("declined").await
}

pub async fn start_on_site(firefox: &Firefox, tabs: &Tabs, btc: bitcoin::Amount) -> Result<()> {
    fill_swap_form(firefox, tabs, btc).await?;
    press_start_until(firefox, "swap-open-approval").await
}

async fn enter_addresses(firefox: &Firefox, monero_address: &str) -> Result<()> {
    switch_to_prompt(firefox).await?;
    firefox
        .fill("swap-addresses-monero", monero_address, STEP)
        .await?;
    firefox.screenshot("addresses").await?;
    firefox.click("swap-addresses-continue", STEP).await
}

async fn press_start_until(firefox: &Firefox, next: &str) -> Result<()> {
    let deadline = tokio::time::Instant::now() + STEP;
    while !firefox.present(next).await? {
        if tokio::time::Instant::now() >= deadline {
            bail!("The start button did not lead to {next}");
        }
        if firefox.present("swap-start").await? {
            match firefox.press("swap-start", STEP).await {
                Ok(()) => {}
                Err(error)
                    if ["stale", "element click intercepted"]
                        .iter()
                        .any(|refusal| format!("{error:#}").contains(refusal)) => {}
                Err(error) => return Err(error),
            }
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    Ok(())
}

pub async fn wait_for_widget_form(firefox: &Firefox, tabs: &Tabs) -> Result<()> {
    firefox.switch_to(&tabs.site).await?;
    firefox.enter_widget(STEP).await?;
    firefox
        .wait_until(
            "the widget to show the swap form with an enabled start button",
            STEP,
            "const start = document.querySelector('[data-testid=\"swap-start\"]');
             return !!document.querySelector('[data-testid=\"swap-sats\"]')
                 && !!start && !start.disabled && !start.closest('[inert]');",
            json!([]),
        )
        .await?;
    firefox.screenshot("widget-form").await
}

async fn fill_swap_form(firefox: &Firefox, tabs: &Tabs, btc: bitcoin::Amount) -> Result<()> {
    firefox.switch_to(&tabs.site).await?;
    firefox.enter_widget(STEP).await?;
    firefox
        .wait_until(
            "the widget to show the swap form",
            STEP,
            "return !!document.querySelector('[data-testid=\"swap-sats\"]');",
            json!([]),
        )
        .await?;

    if firefox.present("widget-swap-started").await? {
        firefox.click("widget-start-next", STEP).await?;
    }

    firefox
        .fill("swap-sats", &format!("{:.8}", btc.to_btc()), STEP)
        .await?;
    firefox.screenshot("swap-requested").await
}

pub async fn sync_deposit(firefox: &Firefox) -> Result<()> {
    switch_to_prompt(firefox).await?;

    firefox
        .wait_until(
            "the wallet to find the deposit",
            STEP,
            "if (!document.querySelector('[data-testid=\"swap-deposit-pane\"]')) return true;
             document.querySelector('[data-testid=\"swap-deposit-sync\"]')?.click();
             return false;",
            json!([]),
        )
        .await?;
    Ok(())
}

pub async fn deposit_asked(firefox: &Firefox) -> Result<bitcoin::Amount> {
    switch_to_prompt(firefox).await?;
    let shown = firefox.text("swap-deposit-amount", STEP).await?;
    let btc = shown
        .split_whitespace()
        .find_map(|word| word.parse::<f64>().ok())
        .with_context(|| format!("The deposit page asks for {shown:?}, which is no amount"))?;
    bitcoin::Amount::from_btc(btc)
        .with_context(|| format!("The deposit page asks for {shown:?}, which is no Bitcoin"))
}

pub async fn tip_height(esplora: &str) -> Result<u32> {
    reqwest::get(format!("{esplora}/blocks/tip/height"))
        .await
        .context("Could not ask electrs for the tip")?
        .text()
        .await
        .context("electrs sent no tip height")?
        .trim()
        .parse()
        .context("The tip height of electrs is not a number")
}

pub async fn wait_for_tip(esplora: &str, height: u32, timeout: Duration) -> Result<()> {
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        let tip = tip_height(esplora).await?;
        if tip >= height {
            return Ok(());
        }
        ensure!(
            tokio::time::Instant::now() < deadline,
            "electrs reached only block {tip} of {height} within {timeout:?}"
        );
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}

pub async fn wait_for_offer(firefox: &Firefox) -> Result<()> {
    switch_to_prompt(firefox).await?;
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

const RELEASE: Duration = Duration::from_secs(30);

pub async fn wait_for_start_released(firefox: &Firefox, tabs: &Tabs) -> Result<()> {
    firefox.switch_to(&tabs.site).await?;
    firefox.enter_widget(RELEASE).await?;
    firefox
        .wait_until(
            "the widget to offer its start again",
            RELEASE,
            "const start = document.querySelector('[data-testid=\"swap-start\"]');
             return !document.querySelector('[data-testid=\"widget-setup-overlay\"]')
                 && !document.querySelector('[data-testid=\"swap-open-approval\"]')
                 && !!start && !start.disabled;",
            json!([]),
        )
        .await?;
    firefox.screenshot("start-released").await?;
    ensure!(
        !firefox.present("swap-setup-failure-dialog").await?,
        "The widget shows a failure dialog for a swap that the person closed"
    );
    Ok(())
}

pub enum FailureShown {
    OnSite,
    InPrompt,
}

pub async fn setup_failure(firefox: &Firefox, tabs: &Tabs, where_: FailureShown) -> Result<String> {
    match where_ {
        FailureShown::OnSite => {
            firefox.switch_to(&tabs.site).await?;
            firefox.enter_widget(STEP).await?;
        }
        FailureShown::InPrompt => {
            switch_to_prompt(firefox).await?;
        }
    }
    let shown = firefox.text("swap-setup-failure-dialog", STEP).await?;
    firefox.screenshot("setup-failed").await?;
    Ok(shown)
}

pub async fn approve_lock(firefox: &Firefox, tabs: &Tabs) -> Result<()> {
    wait_for_prompt(firefox, "lock-bitcoin-confirm").await?;
    firefox.click("lock-bitcoin-confirm", STEP).await?;
    firefox.switch_to(&tabs.wallet).await?;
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

pub async fn wait_until_synced(firefox: &Firefox, tabs: &Tabs) -> Result<()> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox
        .script("location.hash = 'diagnostics';", json!([]))
        .await?;
    firefox.click("diagnostics-section-sync", STEP).await?;
    let before = firefox.text("sync-server-health", STEP).await?;
    firefox
        .wait_until(
            "a sync server to confirm the wallet's changes",
            STEP,
            "const sync = document.querySelector('[data-testid=\"diagnostics-section-sync\"]');
             const health = document.querySelector('[data-testid=\"sync-server-health\"]');
             return !!sync && !!health
                 && sync.dataset.tone === 'success'
                 && health.innerText.trim() !== arguments[0];",
            json!([before]),
        )
        .await?;
    firefox.screenshot("synced").await?;
    firefox.script("location.hash = '';", json!([])).await?;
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

pub async fn received_and_spent(esplora: &str, address: &str) -> Result<(bitcoin::Amount, u64)> {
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

pub async fn paid_to(esplora: &str, txid: &str, address: &str) -> Result<bitcoin::Amount> {
    let raw = reqwest::get(format!("{esplora}/tx/{txid}/raw"))
        .await
        .with_context(|| format!("Could not ask electrs about {txid}"))?
        .bytes()
        .await
        .with_context(|| format!("electrs sent no answer about {txid}"))?;
    let transaction: bitcoin::Transaction = bitcoin::consensus::deserialize(&raw)
        .with_context(|| format!("electrs answered with something other than {txid}"))?;
    let script = address
        .parse::<bitcoin::Address<bitcoin::address::NetworkUnchecked>>()
        .with_context(|| format!("{address} is not a Bitcoin address"))?
        .assume_checked()
        .script_pubkey();

    Ok(transaction
        .output
        .iter()
        .filter(|output| output.script_pubkey == script)
        .map(|output| output.value)
        .sum())
}

pub async fn receive_address(firefox: &Firefox, tabs: &Tabs) -> Result<String> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox
        .script("location.hash = 'wallet';", json!([]))
        .await?;

    let address = firefox.text("receive-address", STEP).await?;
    ensure!(
        address.starts_with("bcrt1"),
        "The Wallet tab shows {address:?}, which is no regtest address"
    );
    firefox.screenshot("receive-address").await?;
    firefox.script("location.hash = '';", json!([])).await?;

    Ok(address)
}

const PANIC_ADDRESS: &str = "moksha-e2e-panic";

pub async fn crash_engine(firefox: &Firefox, tabs: &Tabs) -> Result<String> {
    firefox.switch_to(&tabs.wallet).await?;
    panic_engine(firefox).await?;
    let shown = firefox.text("engine-died-dialog", STEP).await?;
    firefox.screenshot("engine-died").await?;
    Ok(shown)
}

pub async fn crash_engine_and_wait(firefox: &Firefox, tabs: &Tabs) -> Result<()> {
    firefox.switch_to(&tabs.wallet).await?;
    mark_page(firefox).await?;
    panic_engine(firefox).await?;
    wait_for_reload(firefox).await?;
    firefox.screenshot("engine-restarted").await
}

async fn panic_engine(firefox: &Firefox) -> Result<()> {
    let answer = firefox
        .script(
            "const address = arguments[0];
             const port = browser.runtime.connect({ name: 'moksha-wallet-ui' });
             return new Promise((resolve) => {
                 port.onMessage.addListener((message) => {
                     if (message.type === 'state') {
                         port.postMessage({ type: 'state-received' });
                         return;
                     }
                     if (message.id !== 1) return;
                     port.disconnect();
                     resolve(message);
                 });
                 port.postMessage({
                     type: 'call',
                     id: 1,
                     name: 'sendCommand',
                     args: [{ cmd: 'validate_monero_address', args: { address, network: 'testnet' } }],
                 });
             });",
            json!([PANIC_ADDRESS]),
        )
        .await?;
    ensure!(
        answer["type"] == "error",
        "The engine answered the validation of {PANIC_ADDRESS} instead of stopping: {answer}"
    );
    Ok(())
}
