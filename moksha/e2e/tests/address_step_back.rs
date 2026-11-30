#![recursion_limit = "256"]

use anyhow::{Context, Result, ensure};
use moksha_e2e::firefox::Firefox;
use moksha_e2e::steps::Tabs;
use moksha_e2e::{Run, steps};
use serde_json::json;
use std::time::Duration;
use swap::asb::FixedRate;
use swap::protocol::alice::{self, AliceState};
use swap_env::env;

const SWAP: Duration = Duration::from_secs(900);

const BACK: Duration = Duration::from_secs(30);

const NOTICE: Duration = Duration::from_secs(10);

const DEPOSIT: Duration = Duration::from_secs(30);

#[tokio::test]
async fn address_step_back() {
    swap_test_harness::setup_test(env::Regtest, None, None, |mut ctx| async move {
        let run = Run::start(
            "address_step_back",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        let (firefox, tabs) = (&run.firefox, &run.tabs);
        steps::create_wallet(firefox, tabs).await?;

        let first_address = ctx
            .bob_donation_monero_wallet
            .main_wallet()
            .await
            .main_address()
            .await
            .context("Could not read the address of the donation wallet")?
            .to_string();
        let btc = ctx.btc_amount();
        steps::request_swap(firefox, tabs, btc, &first_address).await?;

        back_to_addresses(firefox, tabs, &first_address).await?;
        continue_with_no_address(firefox, tabs).await?;
        let deposit =
            answer_addresses_again(firefox, tabs, &ctx.bob_monero_receive_address().await).await?;

        ctx.fund_bitcoin(&deposit, btc * 10)
            .await
            .context("Could not fund the deposit address")?;
        steps::sync_deposit(firefox, tabs).await?;
        let swap = run.approve_offer(&mut ctx).await?;

        let (alice, ()) = tokio::try_join!(
            async { alice::run(swap, FixedRate::default()).await },
            steps::wait_for_result(firefox, tabs, "Completed", SWAP),
        )?;

        ensure!(
            matches!(alice, AliceState::BtcRedeemed),
            "Alice ended in {alice} rather than redeeming"
        );
        ctx.assert_bob_received_xmr().await;

        Ok(())
    })
    .await;
}

async fn back_to_addresses(firefox: &Firefox, tabs: &Tabs, kept: &str) -> Result<()> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox.click("swap-deposit-back", BACK).await?;
    firefox
        .wait_until(
            "the address step with the kept Monero address",
            BACK,
            "const monero = document.querySelector(
                 '[data-testid=\"swap-addresses-pane\"] [data-testid=\"swap-addresses-monero\"]');
             return !!monero && monero.value === arguments[0];",
            json!([kept]),
        )
        .await?;
    firefox.screenshot("back").await
}

async fn continue_with_no_address(firefox: &Firefox, tabs: &Tabs) -> Result<()> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox.fill("swap-addresses-monero", "", NOTICE).await?;
    firefox
        .wait_until(
            "the address step with an empty Monero box and no notice",
            NOTICE,
            "const pane = document.querySelector('[data-testid=\"swap-addresses-pane\"]');
             const monero = pane?.querySelector('[data-testid=\"swap-addresses-monero\"]');
             return !!monero && monero.value === ''
                 && !pane.querySelector('[data-testid=\"swap-step-box-notice\"]');",
            json!([]),
        )
        .await?;
    firefox.click("swap-addresses-continue", NOTICE).await?;

    firefox
        .wait_until(
            "a notice on the box of the Monero address",
            NOTICE,
            "const pane = document.querySelector('[data-testid=\"swap-addresses-pane\"]');
             const notice = pane?.querySelector('[data-testid=\"swap-step-box-notice\"]');
             return !!notice && notice.innerText.trim() !== ''
                 && getComputedStyle(notice).opacity === '1'
                 && !!notice.parentElement.querySelector('[data-testid=\"swap-addresses-monero\"]');",
            json!([]),
        )
        .await?;
    firefox.screenshot("no-address").await
}

async fn answer_addresses_again(
    firefox: &Firefox,
    tabs: &Tabs,
    monero_address: &str,
) -> Result<String> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox
        .fill("swap-addresses-monero", monero_address, DEPOSIT)
        .await?;
    firefox.screenshot("second-address").await?;
    firefox.click("swap-addresses-continue", DEPOSIT).await?;

    let shown = firefox.text("swap-deposit-address", DEPOSIT).await?;
    firefox.screenshot("second-deposit").await?;

    shown
        .split_whitespace()
        .find(|word| word.starts_with("bcrt1"))
        .map(str::to_owned)
        .with_context(|| format!("The deposit page shows no regtest address: {shown:?}"))
}
