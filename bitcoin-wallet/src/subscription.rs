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

    fn poll_interval(&self) -> Duration {
        SUBSCRIPTION_POLL_INTERVAL
    }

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
            sender.send_replace(new_status);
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

        backend.sleep(backend.poll_interval()).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use bitcoin::hashes::Hash;
    use std::cell::RefCell;

    struct Backend {
        events: RefCell<Vec<&'static str>>,
        receiver: RefCell<Option<watch::Receiver<ScriptStatus>>>,
    }

    impl SubscriptionBackend for &Backend {
        type Instant = ();

        async fn status_of(&self, _: &dyn Watchable) -> Result<ScriptStatus> {
            self.events.borrow_mut().push("status");
            Ok(ScriptStatus::InMempool)
        }

        fn poll_interval(&self) -> Duration {
            Duration::from_secs(30)
        }

        async fn sleep(&self, duration: Duration) {
            assert_eq!(duration, Duration::from_secs(30));
            self.events.borrow_mut().push("sleep");
            self.receiver.borrow_mut().take();
        }

        fn now(&self) {}

        fn elapsed(&self, _: ()) -> Duration {
            Duration::ZERO
        }

        async fn drop_if_unwanted(&self, _: Txid, _: &ScriptBuf) -> bool {
            true
        }
    }

    #[test]
    fn first_status_is_immediate_and_later_checks_use_the_backend_interval() {
        let (sender, receiver) = watch::channel(ScriptStatus::Unseen);
        let backend = Backend {
            events: RefCell::new(Vec::new()),
            receiver: RefCell::new(Some(receiver)),
        };
        futures::executor::block_on(poll_subscription(
            &backend,
            Box::new((Txid::all_zeros(), ScriptBuf::new())),
            sender,
            None,
            Duration::ZERO,
        ));
        assert_eq!(*backend.events.borrow(), ["status", "sleep", "status"]);
    }

    #[test]
    fn idle_polls_update_the_status_for_returning_subscribers() {
        for prior in [ScriptStatus::Unseen, ScriptStatus::from_confirmations(6)] {
            let (sender, _) = watch::channel(prior);
            let backend = Backend {
                events: RefCell::default(),
                receiver: RefCell::default(),
            };
            futures::executor::block_on(poll_subscription(
                &backend,
                Box::new((Txid::all_zeros(), ScriptBuf::new())),
                sender.clone(),
                None,
                Duration::ZERO,
            ));
            assert_eq!(*sender.subscribe().borrow(), ScriptStatus::InMempool);
        }
    }
}
