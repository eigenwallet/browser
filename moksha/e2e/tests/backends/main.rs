macro_rules! run {
    ($suite:literal, $name:ident($($arg:expr),* $(,)?)) => {
        crate::run_scenario($suite, stringify!($name), || $name($($arg),*)).await?
    };
    ($suite:literal, $name:literal, $expr:expr) => {
        crate::run_scenario($suite, $name, || $expr).await?
    };
}

mod esplora;
mod monero;
mod storage;

use anyhow::{Context, Result, bail, ensure};
use moksha_e2e::{BrowserPeer, Command, CommandResult, ErrorInfo, HttpProxy};
use std::future::Future;
use std::time::Instant;

pub(crate) const DEFAULT_DEADLINE_MS: u64 = 5_000;
pub(crate) const SHORT_DEADLINE_MS: u64 = 2_000;

pub(crate) fn init_tracing() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .with_test_writer()
        .try_init();
}

pub(crate) async fn verify_ping(peer: &BrowserPeer) -> Result<()> {
    let reply = peer
        .call(Command::Ping)
        .await
        .context("BrowserPeer Ping call failed")?;
    let CommandResult::Pong = reply else {
        bail!("Expected Pong from BrowserPeer, got {reply:?}");
    };
    Ok(())
}

pub(crate) async fn run_scenario<F, Fut>(suite: &str, name: &str, f: F) -> Result<()>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = Result<()>>,
{
    eprintln!("[e2e/{suite}] START {name}");
    let started = Instant::now();
    f().await
        .with_context(|| format!("Scenario `{suite}::{name}` failed"))?;
    eprintln!(
        "[e2e/{suite}] PASS  {name} ({}ms)",
        started.elapsed().as_millis()
    );
    Ok(())
}

pub(crate) fn expect_error(reply: CommandResult, context: &str) -> Result<ErrorInfo> {
    let CommandResult::Error(info) = reply else {
        bail!("Expected CommandResult::Error for {context}, got {reply:?}");
    };
    Ok(info)
}

pub(crate) fn assert_all_forwarded_ok(proxy: &HttpProxy, label: &str) -> Result<()> {
    let journal = proxy.journal();
    for rec in journal
        .iter()
        .filter(|rec| !rec.method.eq_ignore_ascii_case("OPTIONS"))
    {
        ensure!(
            rec.forwarded && rec.upstream_status == Some(200) && rec.fault_applied.is_none(),
            "Expected clean 200 forward on {label}, saw {rec:?}"
        );
    }
    Ok(())
}
