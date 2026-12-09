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

const PAGE: Duration = Duration::from_secs(60);

const ACCESS: Duration = Duration::from_secs(60);

const NO_WIDGET: Duration = Duration::from_secs(10);

const SITE_SWITCH: &str =
    "const card = [...document.querySelectorAll('[data-testid=\"swap-site-card\"]')]
         .find((card) => card.innerText.includes(arguments[0]));
     if (!card) return null;
     return card.querySelector('input[type=\"checkbox\"]').checked ? 'on' : 'off';";

#[tokio::test]
async fn added_site() {
    swap_test_harness::setup_test(env::Regtest, None, None, |mut ctx| async move {
        let run = Run::start_without_site_access(
            "added_site",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        let (firefox, tabs) = (&run.firefox, &run.tabs);
        steps::create_wallet(firefox, tabs).await?;

        let origin = open_site_on_localhost(firefox, tabs).await?;

        open_site_list(firefox, tabs).await?;
        let listed = firefox.script(SITE_SWITCH, json!([origin])).await?;
        ensure!(
            listed.is_null(),
            "The Settings list {origin} before the person added it (switch: {listed})"
        );

        let offered = choose_open_tab(firefox, &origin).await?;
        ensure!(
            offered == origin,
            "The dialog asks to enable {offered} rather than {origin}"
        );
        let switch = enable_chosen_site(firefox, &origin).await?;
        ensure!(
            switch == "on",
            "The Settings list {origin} with the switch {switch} after the person enabled it"
        );

        wait_for_swap_form(firefox, tabs).await?;

        let btc = ctx.btc_amount();
        run.deposit(&ctx, btc, btc * 10).await?;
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

async fn open_site_on_localhost(firefox: &Firefox, tabs: &Tabs) -> Result<String> {
    firefox.switch_to(&tabs.site).await?;
    let port = firefox.script("return location.port;", json!([])).await?;
    let port = port
        .as_str()
        .context("The port of the site is not a string")?;
    let origin = format!("http://localhost:{port}");

    firefox.navigate(&format!("{origin}/")).await?;
    firefox
        .wait_until(
            "the site's fallback in its swap tag",
            PAGE,
            "return !!document.querySelector('eigenwallet-swap #install-extension');",
            json!([]),
        )
        .await?;
    ensure!(
        firefox.enter_widget(NO_WIDGET).await.is_err(),
        "The extension put its swap widget on {origin} before the person enabled it"
    );
    firefox.screenshot("site-without-access").await?;

    Ok(origin)
}

async fn open_site_list(firefox: &Firefox, tabs: &Tabs) -> Result<()> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox
        .script("location.hash = 'settings/sites';", json!([]))
        .await?;
    firefox
        .wait_until(
            "the site list of the Settings",
            PAGE,
            "return !!document.querySelector('[data-testid=\"add-swap-site\"]');",
            json!([]),
        )
        .await?;
    firefox.screenshot("site-list").await
}

async fn choose_open_tab(firefox: &Firefox, origin: &str) -> Result<String> {
    firefox.click("add-swap-site", PAGE).await?;
    firefox
        .wait_until(
            &format!("an open tab of {origin} that the person can select"),
            PAGE,
            "const row = [...document.querySelectorAll('[data-testid=\"open-tab-site\"]')]
                 .find((row) => row.innerText.includes(arguments[0]));
             if (!row || row.getAttribute('aria-disabled') === 'true') return false;
             row.click();
             return true;",
            json!([origin]),
        )
        .await?;

    let offered = firefox.text("add-website-origin", PAGE).await?;
    firefox.screenshot("site-chosen").await?;
    Ok(offered)
}

async fn enable_chosen_site(firefox: &Firefox, origin: &str) -> Result<String> {
    firefox.press("add-website-enable", PAGE).await?;
    firefox.allow_permission_prompt(PAGE).await?;
    firefox
        .wait_until(
            "the dialog to close after the grant",
            PAGE,
            "return !document.querySelector('[data-testid=\"add-website-dialog\"]');",
            json!([]),
        )
        .await?;
    let switch = firefox
        .wait_until(
            &format!("the Settings to list {origin}"),
            PAGE,
            SITE_SWITCH,
            json!([origin]),
        )
        .await?;
    let switch = switch
        .as_str()
        .context("The state of the switch is not a string")?
        .to_owned();
    firefox.screenshot("site-enabled").await?;
    firefox.script("location.hash = '';", json!([])).await?;
    Ok(switch)
}

async fn wait_for_swap_form(firefox: &Firefox, tabs: &Tabs) -> Result<()> {
    firefox.switch_to(&tabs.site).await?;
    firefox.enter_widget(ACCESS).await?;
    firefox
        .wait_until(
            "the enabled site to show the swap form",
            ACCESS,
            "return !!document.querySelector('[data-testid=\"swap-sats\"]');",
            json!([]),
        )
        .await?;
    firefox.screenshot("site-with-access").await
}
