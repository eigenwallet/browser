use anyhow::{Context, Result, bail, ensure};
use http_body_util::{BodyExt, Full};
use hyper::body::{Bytes, Incoming};
use hyper::header::{ACCESS_CONTROL_ALLOW_ORIGIN, CONTENT_TYPE};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Request, Response};
use hyper_util::rt::TokioIo;
use rust_decimal::Decimal;
use serde_json::json;
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;
use swap::asb::FixedRate;
use swap::protocol::alice;
use swap::protocol::alice::AliceState;
use swap_bob::DisabledProtocols;
use swap_env::config::RefundPolicy;
use swap_env::env;
use tokio::net::TcpListener;

use super::alice_run_until::is_xmr_lock_transaction_sent;

const CONTROL_PORT: u16 = 57345;

const BROWSER_STARTUP_TIMEOUT: Duration = Duration::from_secs(900);

const SWAP_TIMEOUT: Duration = Duration::from_secs(900);

const REJECTION_PATIENCE: Duration = Duration::from_secs(15);

const REJECTED_AMOUNT: bitcoin::Amount = bitcoin::Amount::from_sat(10_000);

#[derive(Clone, Copy, Debug)]
pub struct Scenario {
    pub disabled: DisabledProtocols,
    pub maker_hermes: bool,
    pub outcome: Outcome,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Redeemed,
    RedeemedAfterMakerRestart,
    Refunded,
    Rejected,
    Denied,
    Concurrent,
}

impl Outcome {
    fn wire_name(self) -> &'static str {
        match self {
            Outcome::Redeemed | Outcome::RedeemedAfterMakerRestart => "redeemed",
            Outcome::Refunded => "refunded",
            Outcome::Rejected => "rejected",
            Outcome::Denied => "denied",
            Outcome::Concurrent => "concurrent",
        }
    }

    fn btc(self, ctx: &super::TestContext) -> bitcoin::Amount {
        match self {
            Outcome::Rejected => REJECTED_AMOUNT,
            Outcome::Redeemed
            | Outcome::RedeemedAfterMakerRestart
            | Outcome::Refunded
            | Outcome::Denied
            | Outcome::Concurrent => ctx.btc_amount(),
        }
    }

    fn refund_policy(self) -> Option<RefundPolicy> {
        match self {
            Outcome::Rejected => Some(RefundPolicy {
                anti_spam_deposit_ratio: Decimal::new(5, 2),
                always_withhold_deposit: false,
            }),
            Outcome::Redeemed
            | Outcome::RedeemedAfterMakerRestart
            | Outcome::Refunded
            | Outcome::Denied
            | Outcome::Concurrent => None,
        }
    }

    async fn run_maker(
        self,
        ctx: &mut super::TestContext,
        swap: Option<alice::Swap>,
    ) -> Result<Option<AliceState>> {
        match (self, swap) {
            (Outcome::Redeemed, Some(swap)) => {
                Ok(Some(alice::run(swap, FixedRate::default()).await?))
            }
            (Outcome::RedeemedAfterMakerRestart, Some(swap)) => {
                let stopped =
                    alice::run_until(swap, is_xmr_lock_transaction_sent, FixedRate::default())
                        .await?;

                ensure!(
                    matches!(stopped, AliceState::XmrLockTransactionSent { .. }),
                    "Alice was meant to stop having locked her Monero, but is {stopped}",
                );

                ctx.restart_alice().await;

                let resumed = ctx.alice_next_swap().await;

                ensure!(
                    matches!(resumed.state, AliceState::XmrLockTransactionSent { .. }),
                    "Alice came back up in {}, not where she left the swap",
                    resumed.state,
                );

                Ok(Some(alice::run(resumed, FixedRate::default()).await?))
            }
            (Outcome::Refunded, Some(swap)) => Ok(Some(
                alice::run_until(swap, is_xmr_lock_transaction_sent, FixedRate::default()).await?,
            )),
            (Outcome::Rejected, None) => {
                let taken = tokio::time::timeout(REJECTION_PATIENCE, ctx.alice_next_swap()).await;

                ensure!(
                    taken.is_err(),
                    "Alice took a swap on although she was meant to turn it down",
                );

                Ok(None)
            }
            (Outcome::Denied, Some(_swap)) => Ok(None),
            (Outcome::Concurrent, _) => {
                bail!("the concurrent maker swaps must be run together")
            }
            (outcome, swap) => bail!(
                "{outcome:?} was handed {} to run, which it has no meaning for",
                if swap.is_some() { "a swap" } else { "no swap" },
            ),
        }
    }

    async fn assert(
        self,
        ctx: &mut super::TestContext,
        alice_state: Option<AliceState>,
    ) -> Result<()> {
        match (self, alice_state) {
            (Outcome::Redeemed | Outcome::RedeemedAfterMakerRestart, Some(alice_state)) => {
                ctx.assert_alice_redeemed(alice_state).await;
                ctx.assert_bob_received_xmr().await;
            }
            (Outcome::Refunded, Some(alice_state)) => {
                ensure!(
                    matches!(alice_state, AliceState::XmrLockTransactionSent { .. }),
                    "Alice was meant to stop having locked her Monero, but is {alice_state}",
                );

                ctx.assert_bob_received_no_xmr().await;
            }
            (Outcome::Rejected, None) => {}
            (Outcome::Denied, None) => ctx.assert_bob_received_no_xmr().await,
            (Outcome::Concurrent, _) => {
                bail!("the concurrent maker outcome must be asserted for both swaps together")
            }
            (outcome, alice_state) => {
                bail!("{outcome:?} left Alice in {alice_state:?}, which it has no meaning for")
            }
        }

        Ok(())
    }
}

pub async fn run_swap(scenario: Scenario) {
    let refund_policy = scenario.outcome.refund_policy();

    super::setup_test(env::Regtest, None, refund_policy, |mut ctx| async move {
        if !scenario.maker_hermes {
            ctx.disable_alice_hermes().await;
        }

        let listener = TcpListener::bind(("127.0.0.1", CONTROL_PORT))
            .await
            .context("Could not bind the control port for the browser")?;

        let (black_hole_url, black_hole) = black_hole().await?;

        let mut browser = spawn_browser_taker()
            .await
            .context("Could not start the browser taker")?;
        browser
            .grant_durable_storage()
            .await
            .context("Could not grant durable storage to the browser taker")?;

        let serving = async {
            let starting = AtomicBool::new(false);

            let mut server = http1::Builder::new();
            server.keep_alive(false);

            loop {
                let stream = tokio::select! {
                    accepted = listener.accept() => accepted?.0,
                    exit = browser.wait() => bail!(
                        "The browser taker exited before starting a swap: {}",
                        exit.context("Could not wait for the browser taker")?
                    ),
                };

                server
                    .serve_connection(
                        TokioIo::new(stream),
                        service_fn(|request| {
                            control(
                                request,
                                &ctx,
                                scenario,
                                &starting,
                                (&black_hole_url, &black_hole),
                            )
                        }),
                    )
                    .await
                    .map_err(anyhow::Error::new)
                    .context("Could not serve the browser a control request")?;

                if starting.load(Ordering::SeqCst) {
                    return Ok::<_, anyhow::Error>(());
                }
            }
        };

        tokio::time::timeout(BROWSER_STARTUP_TIMEOUT, serving)
            .await
            .context("The browser never got as far as starting a swap")??;

        if scenario.outcome == Outcome::Concurrent {
            return run_concurrent(&mut ctx, &mut browser).await;
        }

        let alice_swap = match scenario.outcome {
            Outcome::Rejected => None,
            _ => Some(tokio::select! {
                swap = ctx.alice_next_swap() => swap,
                exit = browser.wait() => bail!(
                    "The browser taker exited before the swap reached the maker: {}",
                    exit.context("Could not wait for the browser taker")?
                ),
            }),
        };

        let (alice_state, browser_exit) = tokio::time::timeout(
            SWAP_TIMEOUT,
            futures::future::join(
                scenario.outcome.run_maker(&mut ctx, alice_swap),
                browser.wait(),
            ),
        )
        .await
        .context("The swap did not finish in time")?;

        let browser_exit = browser_exit.context("Could not wait for the browser taker")?;
        if !browser_exit.success() {
            bail!("The browser taker failed: {browser_exit}");
        }

        scenario.outcome.assert(&mut ctx, alice_state?).await
    })
    .await;
}

async fn run_concurrent(ctx: &mut super::TestContext, browser: &mut BrowserTaker) -> Result<()> {
    let first = next_browser_swap(ctx, browser).await?;
    let first_id = first.swap_id;
    let first = tokio::spawn(alice::run(first, FixedRate::default()));
    let second = next_browser_swap(ctx, browser).await?;

    ensure!(
        first_id != second.swap_id,
        "Alice received the same swap identity twice"
    );
    let second = tokio::spawn(alice::run(second, FixedRate::default()));

    let maker = async {
        let first = first.await.context("Alice's first swap task panicked")??;
        let second = second
            .await
            .context("Alice's second swap task panicked")??;
        Ok::<_, anyhow::Error>((first, second))
    };
    let (alice_states, browser_exit) =
        tokio::time::timeout(SWAP_TIMEOUT, futures::future::join(maker, browser.wait()))
            .await
            .context("The concurrent swaps did not finish in time")?;

    let browser_exit = browser_exit.context("Could not wait for the browser taker")?;
    ensure!(
        browser_exit.success(),
        "The browser taker failed: {browser_exit}"
    );

    let (first_state, second_state) = alice_states?;
    ensure!(
        matches!(first_state, AliceState::BtcRedeemed),
        "Alice's first concurrent swap ended in {first_state}"
    );
    ensure!(
        matches!(second_state, AliceState::BtcRedeemed),
        "Alice's second concurrent swap ended in {second_state}"
    );
    ctx.assert_bob_received_xmr().await;

    Ok(())
}

async fn next_browser_swap(
    ctx: &mut super::TestContext,
    browser: &mut BrowserTaker,
) -> Result<alice::Swap> {
    tokio::select! {
        swap = ctx.alice_next_swap() => Ok(swap),
        exit = browser.wait() => bail!(
            "The browser taker exited before both swaps reached the maker: {}",
            exit.context("Could not wait for the browser taker")?
        ),
    }
}

fn funding_amount(ctx: &super::TestContext) -> bitcoin::Amount {
    ctx.btc_amount() * 10
}

fn funding_outputs(outcome: Outcome) -> u64 {
    if outcome == Outcome::Concurrent {
        return 2;
    }

    1
}

fn total_funding(ctx: &super::TestContext, outcome: Outcome) -> bitcoin::Amount {
    bitcoin::Amount::from_sat(funding_amount(ctx).to_sat() * funding_outputs(outcome))
}

struct BrowserTaker {
    test: tokio::process::Child,
    _driver: tokio::process::Child,
    webdriver_url: String,
}

#[derive(serde::Deserialize)]
struct WebDriverResponse<T> {
    value: T,
}

#[derive(serde::Deserialize)]
struct WebDriverSession {
    id: String,
}

impl BrowserTaker {
    async fn wait(&mut self) -> std::io::Result<std::process::ExitStatus> {
        self.test.wait().await
    }

    async fn grant_durable_storage(&mut self) -> Result<()> {
        let client = reqwest::Client::new();
        let deadline = tokio::time::Instant::now() + BROWSER_STARTUP_TIMEOUT;

        loop {
            if let Some(exit) = self
                .test
                .try_wait()
                .context("Could not inspect the browser test process")?
            {
                bail!("The browser test exited before its storage grant: {exit}");
            }

            let sessions = client
                .get(format!("{}/sessions", self.webdriver_url))
                .send()
                .await
                .context("Could not query ChromeDriver sessions")?
                .error_for_status()
                .context("ChromeDriver rejected the session query")?
                .json::<WebDriverResponse<Vec<WebDriverSession>>>()
                .await
                .context("ChromeDriver returned an invalid session list")?;

            if sessions.value.len() > 1 {
                bail!("ChromeDriver reported more than one browser test session");
            }

            if let Some(session) = sessions.value.first() {
                let current_url = client
                    .get(format!("{}/session/{}/url", self.webdriver_url, session.id))
                    .send()
                    .await
                    .context("Could not ask ChromeDriver for the browser origin")?
                    .error_for_status()
                    .context("ChromeDriver rejected the browser-origin query")?
                    .json::<WebDriverResponse<String>>()
                    .await
                    .context("ChromeDriver returned an invalid browser origin")?;
                let current_url = url::Url::parse(&current_url.value)
                    .context("ChromeDriver returned a malformed browser URL")?;

                if matches!(current_url.scheme(), "http" | "https") {
                    let origin = current_url.origin().ascii_serialization();
                    client
                        .post(format!(
                            "{}/session/{}/goog/cdp/execute",
                            self.webdriver_url, session.id
                        ))
                        .json(&json!({
                            "cmd": "Browser.grantPermissions",
                            "params": {
                                "origin": origin,
                                "permissions": ["durableStorage"],
                            },
                        }))
                        .send()
                        .await
                        .context("Could not send Chrome's durable-storage grant")?
                        .error_for_status()
                        .context("Chrome rejected the durable-storage grant")?;

                    return Ok(());
                }
            }

            ensure!(
                tokio::time::Instant::now() < deadline,
                "ChromeDriver never exposed the navigated browser test session"
            );
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }
}

async fn spawn_browser_taker() -> Result<BrowserTaker> {
    let chromedriver = std::env::var("CHROMEDRIVER").context(
        "CHROMEDRIVER is not set. This test drives a real browser; point it at a chromedriver \
         whose version matches the `chrome` on PATH.",
    )?;

    let port = std::net::TcpListener::bind(("127.0.0.1", 0))
        .context("Could not reserve a ChromeDriver port")?
        .local_addr()
        .context("The ChromeDriver port reservation has no address")?
        .port();
    let webdriver_url = format!("http://127.0.0.1:{port}");
    let mut driver = tokio::process::Command::new(chromedriver)
        .arg(format!("--port={port}"))
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .kill_on_drop(true)
        .spawn()
        .context("Could not start ChromeDriver")?;

    let client = reqwest::Client::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
    loop {
        if client
            .get(format!("{webdriver_url}/status"))
            .send()
            .await
            .is_ok_and(|response| response.status().is_success())
        {
            break;
        }

        if let Some(exit) = driver
            .try_wait()
            .context("Could not inspect ChromeDriver")?
        {
            bail!("ChromeDriver exited during startup: {exit}");
        }

        ensure!(
            tokio::time::Instant::now() < deadline,
            "ChromeDriver did not become ready within 30 seconds"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }

    let crate_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("the swap crate to have a parent directory")
        .join("moksha")
        .join("engine");

    let test = tokio::process::Command::new("cargo")
        .current_dir(crate_dir)
        .args([
            "test",
            "--release",
            "--target",
            "wasm32-unknown-unknown",
            "--",
            "tests::browser_swap",
            "--include-ignored",
            "--exact",
            "--nocapture",
        ])
        .env("CHROMEDRIVER_REMOTE", &webdriver_url)
        .env_remove("CHROMEDRIVER")
        .env(
            "WASM_BINDGEN_TEST_TIMEOUT",
            SWAP_TIMEOUT.as_secs().to_string(),
        )
        .env("WASM_BINDGEN_TEST_NO_ORIGIN_ISOLATION", "1")
        .env("WASM_BINDGEN_USE_DEDICATED_WORKER", "1")
        .env_remove("CC")
        .env_remove("CXX")
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .kill_on_drop(true)
        .spawn()
        .context("Could not run `cargo test` for moksha-engine")?;

    Ok(BrowserTaker {
        test,
        _driver: driver,
        webdriver_url,
    })
}

#[derive(Default)]
struct BlackHole {
    requested: AtomicUsize,
    closed: AtomicUsize,
}

async fn black_hole() -> Result<(String, Arc<BlackHole>)> {
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .context("Could not bind a black-hole port for the browser")?;

    let url = format!(
        "http://{}",
        listener
            .local_addr()
            .context("The black-hole listener has no address")?
    );

    let observed = Arc::new(BlackHole::default());
    let reporting = observed.clone();

    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let observed = observed.clone();

            tokio::spawn(async move {
                let mut counted = false;

                loop {
                    if stream.readable().await.is_err() {
                        return;
                    }

                    let mut buffer = [0u8; 1024];

                    let read = match stream.try_read(&mut buffer) {
                        Ok(read) => read,
                        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => continue,
                        Err(_) => break,
                    };

                    if read == 0 {
                        break;
                    }

                    if !counted {
                        counted = true;
                        observed.requested.fetch_add(1, Ordering::SeqCst);
                    }
                }

                observed.closed.fetch_add(1, Ordering::SeqCst);
            });
        }
    });

    Ok((url, reporting))
}

async fn control(
    request: Request<Incoming>,
    ctx: &super::TestContext,
    scenario: Scenario,
    starting: &AtomicBool,
    black_hole: (&str, &BlackHole),
) -> Result<Response<Full<Bytes>>> {
    let (black_hole_url, black_hole) = black_hole;
    let path = request.uri().path().to_owned();

    let body = match path.as_str() {
        "/storage-ready" => "ok".to_owned(),
        "/setup" => json!({
            "esplora_url": ctx.esplora_url(),
            "blackhole_url": black_hole_url,
            "monero_nodes": [ctx.monerod_url()],
            "maker": ctx.maker_websocket_multiaddr(),
            "monero_receive_address": ctx.bob_monero_receive_address().await,
            "btc_sats": scenario.outcome.btc(ctx).to_sat(),
            "funding_sats": total_funding(ctx, scenario.outcome).to_sat(),
            "disabled_transfer_proof": scenario.disabled.transfer_proof,
            "disabled_encrypted_signature": scenario.disabled.encrypted_signature,
            "maker_hermes": scenario.maker_hermes,
            "outcome": scenario.outcome.wire_name(),
        })
        .to_string(),
        "/fund" => {
            let address = request
                .into_body()
                .collect()
                .await
                .context("Could not read the address the browser wants funded")?
                .to_bytes();
            let address =
                std::str::from_utf8(&address).context("The request body was not valid UTF-8")?;

            for output in 0..funding_outputs(scenario.outcome) {
                ctx.fund_bitcoin(address, funding_amount(ctx))
                    .await
                    .with_context(|| {
                        format!("Could not fund browser wallet output {}", output + 1)
                    })?;
            }

            "ok".to_owned()
        }
        "/blackhole" => json!({
            "requested": black_hole.requested.load(Ordering::SeqCst),
            "closed": black_hole.closed.load(Ordering::SeqCst),
        })
        .to_string(),
        "/starting" => {
            starting.store(true, Ordering::SeqCst);

            "ok".to_owned()
        }
        other => bail!("The browser asked for {other}, which this test does not serve"),
    };

    Response::builder()
        .header(ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(CONTENT_TYPE, "text/plain")
        .body(Full::new(Bytes::from(body)))
        .context("Could not build a control response")
}
