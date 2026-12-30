#![recursion_limit = "256"]

use anyhow::{Context, Result, ensure};
use moksha_e2e::firefox::Firefox;
use moksha_e2e::steps::Tabs;
use moksha_e2e::{Run, steps};
use serde_json::json;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use swap::asb::FixedRate;
use swap::protocol::alice::{self, AliceState};
use swap_env::env;

const SWAP: Duration = Duration::from_secs(900);

const LOCK: Duration = Duration::from_secs(180);

const PAGE: Duration = Duration::from_secs(60);

const REOPEN: Duration = Duration::from_secs(180);

const MONERO_LOCK: Duration = Duration::from_secs(120);

const HOLD: Duration = Duration::from_secs(20);

const PANIC: &str = "moksha-e2e stopped the engine on purpose";

static STOPPED: AtomicBool = AtomicBool::new(false);

static MONERO_LOCKED: AtomicBool = AtomicBool::new(false);

static SIGNED_WHILE_STOPPED: AtomicBool = AtomicBool::new(false);

#[tokio::test]
async fn engine_crash_recovery_mode() {
    swap_test_harness::setup_test(env::Regtest, None, None, |mut ctx| async move {
        let run = Run::start(
            "engine_crash_recovery_mode",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        let (firefox, tabs) = (&run.firefox, &run.tabs);
        steps::create_wallet(firefox, tabs).await?;
        steps::crash_engine_and_wait(firefox, tabs).await?;

        let btc = ctx.btc_amount();
        let funding = btc * 10;
        let deposit = run.deposit(&ctx, btc, funding).await?;
        let swap = run.approve_offer(&mut ctx).await?;
        let esplora = ctx.esplora_url();

        let (alice, ()) = tokio::try_join!(
            async {
                tokio::time::timeout(
                    SWAP,
                    alice::run_until(swap, observe_alice, FixedRate::default()),
                )
                .await
                .with_context(|| format!("Alice did not finish the swap within {SWAP:?}"))?
            },
            async {
                steps::wait_until_spent(&esplora, &deposit, LOCK).await?;
                STOPPED.store(true, Ordering::SeqCst);
                let died = steps::crash_engine(firefox, tabs).await?;
                ensure!(
                    died.contains(PANIC),
                    "The dialog does not show the panic of the engine: {died}"
                );

                steps::press_and_wait_for_reload(firefox, "engine-died-recovery").await?;
                stay_in_recovery(firefox, tabs).await?;

                STOPPED.store(false, Ordering::SeqCst);
                steps::press_and_wait_for_reload(firefox, "recovery-reopen").await?;
                steps::wait_for_result(firefox, tabs, "Completed", SWAP).await
            },
        )?;

        ensure!(
            !SIGNED_WHILE_STOPPED.load(Ordering::SeqCst),
            "Alice got the encrypted signature before the wallet was reopened"
        );
        ensure!(
            matches!(alice, AliceState::BtcRedeemed),
            "Alice ended in {alice} rather than redeeming"
        );
        ctx.assert_bob_received_xmr().await;

        steps::restart_engine(firefox).await?;
        firefox.script("location.hash = '';", json!([])).await?;
        let started = firefox
            .wait_until(
                "the restart to open the wallet or recovery mode",
                REOPEN,
                "if (document.querySelector('[data-testid=\"recovery-mode\"]')) return 'recovery';
                 return !!document.querySelector(
                     '[data-testid=\"extension-dashboard\"], [data-testid^=\"swap-card-\"]') && 'wallet';",
                json!([]),
            )
            .await?;
        ensure!(
            started == json!("wallet"),
            "The restart after the swap started in recovery mode again"
        );
        steps::wait_for_balance(firefox, tabs, funding - btc - btc / 10..=funding - btc).await?;

        Ok(())
    })
    .await;
}

fn observe_alice(state: &AliceState) -> bool {
    if matches!(state, AliceState::XmrLockTransactionSent { .. }) {
        MONERO_LOCKED.store(true, Ordering::SeqCst);
    }
    if matches!(state, AliceState::EncSigLearned { .. }) && STOPPED.load(Ordering::SeqCst) {
        SIGNED_WHILE_STOPPED.store(true, Ordering::SeqCst);
    }
    false
}

async fn stay_in_recovery(firefox: &Firefox, tabs: &Tabs) -> Result<()> {
    firefox.switch_to(&tabs.wallet).await?;
    let notice = firefox.text("recovery-mode", PAGE).await?;
    firefox.screenshot("recovery-mode").await?;
    ensure!(
        notice.contains("the selected wallet "),
        "Recovery mode does not keep a wallet selected: {notice}"
    );

    firefox
        .script("location.hash = 'diagnostics';", json!([]))
        .await?;
    firefox.click("diagnostics-section-crashes", PAGE).await?;
    let crashes = firefox.text("engine-crashes", PAGE).await?;
    firefox.screenshot("crashes").await?;
    ensure!(
        crashes.contains("Engine crashes (2)") && crashes.contains(PANIC),
        "The diagnostics do not list the crash: {crashes}"
    );
    firefox
        .script("location.hash = 'settings/wallet';", json!([]))
        .await?;
    let wallet = firefox
        .wait_until(
            "the Settings page",
            PAGE,
            "const backup = document.querySelector('[data-testid=\"wallet-backup-download\"]');
             if (!backup) return null;
             return {
                 backup: !backup.disabled,
                 balance: !!document.querySelector('[data-testid=\"bitcoin-balance\"]'),
             };",
            json!([]),
        )
        .await?;
    firefox.screenshot("recovery-wallet").await?;
    ensure!(
        wallet == json!({ "backup": false, "balance": false }),
        "Recovery mode opened the wallet: {wallet}"
    );
    firefox.script("location.hash = '';", json!([])).await?;
    let wallet_tab = firefox
        .wait_until(
            "the Wallet tab in the tab row",
            PAGE,
            "const tab = document.querySelector('[data-testid=\"app-tab-wallet\"]');
             return tab ? { disabled: tab.disabled } : null;",
            json!([]),
        )
        .await?;
    ensure!(
        wallet_tab == json!({ "disabled": true }),
        "Recovery mode lets the person open the Wallet tab: {wallet_tab}"
    );

    let deadline = tokio::time::Instant::now() + MONERO_LOCK;
    while !MONERO_LOCKED.load(Ordering::SeqCst) {
        ensure!(
            tokio::time::Instant::now() < deadline,
            "Alice did not lock her Monero within {MONERO_LOCK:?}"
        );
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    let until = tokio::time::Instant::now() + HOLD;
    while tokio::time::Instant::now() < until {
        ensure!(
            firefox.present("recovery-mode").await?,
            "The wallet tab left recovery mode before the person reopened the wallet"
        );
        ensure!(
            !firefox.present("open-swaps-notice").await?,
            "The wallet tab shows an open swap in recovery mode: {}",
            firefox.text("open-swaps-notice", PAGE).await?
        );
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    firefox.screenshot("recovery-held").await?;
    ensure!(
        !SIGNED_WHILE_STOPPED.load(Ordering::SeqCst),
        "Alice got the encrypted signature while the wallet was in recovery mode"
    );
    Ok(())
}
