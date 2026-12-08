#![recursion_limit = "256"]

use anyhow::{Context, Result, bail, ensure};
use moksha_e2e::firefox::Firefox;
use moksha_e2e::steps::Tabs;
use moksha_e2e::{Run, steps};
use serde_json::json;
use std::time::Duration;
use swap::asb::FixedRate;
use swap::monero;
use swap::monero::wallet::no_listener;
use swap::protocol::alice::{self, AliceState};
use swap_env::env;

const SWAPS: Duration = Duration::from_secs(900);

const LOCK: Duration = Duration::from_secs(180);

const PAGE: Duration = Duration::from_secs(60);

const RECEIVE: Duration = Duration::from_secs(120);

#[tokio::test]
async fn concurrent_swaps() {
    swap_test_harness::setup_test(env::Regtest, None, None, |mut ctx| async move {
        let run = Run::start(
            "concurrent_swaps",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        let (firefox, tabs) = (&run.firefox, &run.tabs);
        steps::create_wallet(firefox, tabs).await?;

        let btc = ctx.btc_amount();
        let deposit = run.deposit(&ctx, btc, btc * 10).await?;
        let first = run.approve_offer(&mut ctx).await?;
        let first_id = first.swap_id.to_string();
        let first_xmr = locked_monero(&first)?;

        steps::wait_until_spent(&ctx.esplora_url(), &deposit, LOCK).await?;
        steps::wait_for_balance(firefox, tabs, btc * 2..=btc * 9).await?;
        widget_says_started(firefox, tabs).await?;

        let second_address = ctx
            .bob_donation_monero_wallet
            .main_wallet()
            .await
            .main_address()
            .await
            .context("Could not read the address of the donation wallet")?
            .to_string();
        steps::request_funded_swap(firefox, tabs, btc / 2, &second_address).await?;
        wait_for_both_swaps(firefox, tabs, &first_id).await?;

        let first_alice = tokio::spawn(alice::run(first, FixedRate::default()));
        let second = run.approve_offer(&mut ctx).await?;
        ensure!(
            second.swap_id.to_string() != first_id,
            "The maker got the same swap {first_id} two times"
        );
        let second_id = second.swap_id.to_string();
        let second_xmr = locked_monero(&second)?;

        let (first_alice, second_alice, ()) = tokio::try_join!(
            async { first_alice.await.context("The first swap of the maker panicked")? },
            async { alice::run(second, FixedRate::default()).await },
            async {
                wait_for_completed(firefox, &tabs.wallet, &first_id, SWAPS).await?;
                wait_for_completed(firefox, &tabs.wallet, &second_id, SWAPS).await
            },
        )?;
        ensure!(
            matches!(first_alice, AliceState::BtcRedeemed),
            "Alice ended the first swap in {first_alice} rather than redeeming"
        );
        ensure!(
            matches!(second_alice, AliceState::BtcRedeemed),
            "Alice ended the second swap in {second_alice} rather than redeeming"
        );

        let bob = received_monero(&ctx.bob_monero_wallet, "The wallet of Bob").await?;
        let donation =
            received_monero(&ctx.bob_donation_monero_wallet, "The donation wallet").await?;
        ensure!(
            bob > second_xmr && bob <= first_xmr,
            "The wallet of Bob holds {bob}, but the first swap locked {first_xmr} and the second {second_xmr}"
        );
        ensure!(
            donation <= second_xmr,
            "The donation wallet holds {donation}, more than the {second_xmr} that the second swap locked"
        );

        Ok(())
    })
    .await;
}

fn locked_monero(swap: &alice::Swap) -> Result<monero::Amount> {
    let AliceState::Started { state3 } = &swap.state else {
        bail!(
            "The maker got swap {} in {} rather than at its start",
            swap.swap_id,
            swap.state
        );
    };
    Ok(state3.xmr)
}

async fn widget_says_started(firefox: &Firefox, tabs: &Tabs) -> Result<()> {
    firefox.switch_to(&tabs.site).await?;
    firefox.enter_widget(PAGE).await?;
    let cards = firefox
        .wait_until(
            "the widget to say that the first swap started",
            PAGE,
            "if (!document.querySelector('[data-testid=\"widget-swap-started\"]')) return null;
             return { cards: document.querySelectorAll('[data-testid^=\"swap-card-\"]').length };",
            json!([]),
        )
        .await?;
    ensure!(
        cards == json!({ "cards": 0 }),
        "The widget shows swap cards: {cards}"
    );
    firefox.screenshot("widget-swap-started").await?;
    firefox.click("widget-start-next", PAGE).await?;
    firefox
        .wait_until(
            "the widget to show the swap form again",
            PAGE,
            "const sats = document.querySelector('[data-testid=\"swap-sats\"]');
             return !!sats && !sats.closest('[inert]');",
            json!([]),
        )
        .await?;
    firefox.screenshot("widget-form-beside-swap").await
}

async fn wait_for_both_swaps(firefox: &Firefox, tabs: &Tabs, first_id: &str) -> Result<()> {
    steps::switch_to_prompt(firefox).await?;
    firefox
        .wait_until(
            "the prompt window to show the setup of the second swap",
            PAGE,
            "return [...document.querySelectorAll(
                 '[data-testid^=\"swap-start-\"], [data-testid=\"lock-bitcoin-approval\"]',
             )].some((setup) => setup.dataset.testid !== `swap-start-${arguments[0]}`);",
            json!([first_id]),
        )
        .await?;
    firefox.screenshot("second-setup").await?;

    firefox.switch_to(&tabs.wallet).await?;
    firefox
        .wait_until(
            "the wallet tab to show the running first swap alone",
            PAGE,
            "const first = document.querySelector(`[data-testid=\"swap-card-${arguments[0]}\"]`);
             if (!first || first.querySelector('[data-testid=\"swap-result-chip\"]')) return false;
             const header = document.querySelector('[data-testid=\"open-swaps-notice\"]');
             return header?.innerText.trim() === 'One swap running';",
            json!([first_id]),
        )
        .await?;
    firefox.screenshot("two-swaps").await
}

async fn wait_for_completed(
    firefox: &Firefox,
    tab: &str,
    swap_id: &str,
    timeout: Duration,
) -> Result<()> {
    firefox.switch_to(tab).await?;
    firefox
        .wait_until(
            &format!("swap {swap_id} to be completed"),
            timeout,
            "const card = document.querySelector(`[data-testid=\"swap-card-${arguments[0]}\"]`);
             return card?.querySelector('[data-testid=\"swap-result-chip\"]')
                 ?.innerText.trim() === 'Completed';",
            json!([swap_id]),
        )
        .await?;
    firefox.screenshot("result").await
}

async fn received_monero(wallets: &monero::Wallets, name: &str) -> Result<monero::Amount> {
    tokio::time::timeout(RECEIVE, async {
        let wallet = wallets.main_wallet().await;
        loop {
            wallet.wait_until_synced(no_listener()).await?;
            let balance: monero::Amount = wallet.total_balance().await?.into();
            if balance > monero::Amount::ZERO {
                return Ok(balance);
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    })
    .await
    .with_context(|| format!("{name} received no Monero within {RECEIVE:?}"))?
}
