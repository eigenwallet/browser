#![recursion_limit = "256"]

use anyhow::{Context, Result, ensure};
use moksha_e2e::firefox::Firefox;
use moksha_e2e::steps::FailureShown;
use moksha_e2e::{Run, steps};
use serde_json::json;
use std::time::Duration;
use swap_env::env;

const OFFER_DEADLINE: Duration = Duration::from_secs(90);

const LEAST_TIME_LEFT: Duration = Duration::from_secs(60);

const COUNTDOWN: Duration = Duration::from_secs(10);

const LATENESS: Duration = Duration::from_secs(15);

const MAKER_PATIENCE: Duration = Duration::from_secs(15);

#[tokio::test]
async fn lock_approval_expired() {
    swap_test_harness::setup_test(env::Regtest, None, None, |mut ctx| async move {
        let run = Run::start(
            "lock_approval_expired",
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
        let (time_left, counted) = countdown(firefox).await?;
        ensure!(
            (LEAST_TIME_LEFT..=OFFER_DEADLINE).contains(&time_left),
            "The offer ends in {time_left:?}, which is not between {LEAST_TIME_LEFT:?} and the \
             {OFFER_DEADLINE:?} that the person has to answer it"
        );
        wait_for_countdown_below(firefox, time_left).await?;

        firefox
            .wait_until(
                "the approval to leave the wallet after the deadline of the offer",
                time_left + LATENESS,
                "return !document.querySelector('[data-testid=\"lock-bitcoin-confirm\"]');",
                json!([]),
            )
            .await?;
        let expired = counted.elapsed();
        ensure!(
            expired + Duration::from_secs(2) >= time_left,
            "The approval left the wallet {expired:?} after the offer showed {time_left:?} left, \
             which is before its deadline"
        );

        let in_wallet = steps::setup_failure(firefox, tabs, FailureShown::InPrompt).await?;
        ensure!(
            in_wallet.contains("The offer ran out of time")
                && in_wallet.contains("90 seconds to answer"),
            "The wallet shows {in_wallet:?}, which does not say that the offer ran out of time"
        );
        ensure!(
            !firefox.present("lock-bitcoin-receipt").await?
                && !firefox.present("lock-bitcoin-confirm").await?,
            "The wallet still shows the offer, or its approval, after its deadline"
        );

        let on_site = steps::setup_failure(firefox, tabs, FailureShown::OnSite).await?;
        ensure!(
            on_site.contains("The offer ran out of time"),
            "The site shows {on_site:?}, which does not say that the offer ran out of time"
        );

        ensure!(
            tokio::time::timeout(MAKER_PATIENCE, ctx.alice_next_swap())
                .await
                .is_err(),
            "The maker got a swap although the offer ran out of time"
        );
        ctx.assert_bob_received_no_xmr().await;
        let (received, spent) = steps::received_and_spent(&ctx.esplora_url(), &deposit).await?;
        ensure!(
            received == funding && spent == 0,
            "The deposit is {funding} and no transaction must spend it, but electrs shows \
             {received} paid to {deposit} and {spent} spent outputs"
        );
        steps::wait_for_balance(firefox, tabs, funding..=funding).await?;

        Ok(())
    })
    .await;
}

async fn countdown(firefox: &Firefox) -> Result<(Duration, tokio::time::Instant)> {
    steps::switch_to_prompt(firefox).await?;
    let before = tokio::time::Instant::now();
    let shown = firefox.text("lock-bitcoin-expiry", COUNTDOWN).await?;
    let seconds = shown
        .split_whitespace()
        .find_map(|word| word.parse().ok())
        .with_context(|| format!("The offer shows no countdown in seconds: {shown:?}"))?;
    Ok((Duration::from_secs(seconds), before))
}

async fn wait_for_countdown_below(firefox: &Firefox, time_left: Duration) -> Result<()> {
    firefox
        .wait_until(
            &format!("the countdown on the offer to go below {time_left:?}"),
            COUNTDOWN,
            "if (!document.querySelector('[data-testid=\"lock-bitcoin-confirm\"]')) {
                 throw new Error('The approval left the wallet before its countdown went down');
             }
             const shown = document.querySelector('[data-testid=\"lock-bitcoin-expiry\"]')?.innerText;
             const seconds = shown?.match(/([0-9]+) s/);
             return !!seconds && Number(seconds[1]) < arguments[0];",
            json!([time_left.as_secs()]),
        )
        .await?;
    Ok(())
}
