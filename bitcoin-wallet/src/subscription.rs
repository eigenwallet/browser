use crate::primitives::{ScriptStatus, Watchable};
use crate::trace_status_change;
use anyhow::Result;
use bitcoin::{ScriptBuf, Txid};
use std::time::Duration;
use tokio::sync::watch;

pub const SUBSCRIPTION_POLL_INTERVAL: Duration = Duration::from_secs(5);

#[allow(async_fn_in_trait)]
pub trait SubscriptionBackend {
    type Instant: Copy;

    async fn status_of(&self, tx: &dyn Watchable) -> Result<ScriptStatus>;

    async fn sleep(&self, duration: Duration);

    fn now(&self) -> Self::Instant;

    fn elapsed(&self, since: Self::Instant) -> Duration;

    async fn drop_if_unwanted(&self, txid: Txid, script: &ScriptBuf) -> bool;
}

pub async fn poll_subscription<B: SubscriptionBackend>(
    backend: B,
    tx: Box<dyn Watchable>,
    sender: watch::Sender<ScriptStatus>,
    initial_status: Option<ScriptStatus>,
    idle_timeout: Duration,
) {
    let txid = tx.id();
    let script = tx.script();

    let mut last_status = initial_status;
    let mut idle_since: Option<B::Instant> = None;

    loop {
        let new_status = backend.status_of(&*tx).await.unwrap_or_else(|error| {
            tracing::warn!(%txid, ?error, "Failed to get status of script");
            ScriptStatus::Retrying
        });

        if new_status != ScriptStatus::Retrying {
            last_status = Some(trace_status_change(txid, last_status, new_status));
            let _ = sender.send(new_status);
        }

        if sender.receiver_count() > 0 {
            idle_since = None;
        } else if backend.elapsed(*idle_since.get_or_insert_with(|| backend.now())) >= idle_timeout
        {
            if backend.drop_if_unwanted(txid, &script).await {
                tracing::debug!(%txid, ?idle_timeout, "No subscribers for transaction status, dropping subscription");
                return;
            }

            idle_since = None;
        }

        backend.sleep(SUBSCRIPTION_POLL_INTERVAL).await;
    }
}
