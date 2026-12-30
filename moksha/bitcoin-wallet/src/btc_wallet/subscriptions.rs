use super::script_status::status_of_script;
use crate::wallet;
use anyhow::Result;
use bdk_wallet::bitcoin::{ScriptBuf, Txid};
use bitcoin_wallet::primitives::{ScriptStatus, Watchable};
use bitcoin_wallet::SubscriptionBackend;
use std::time::Duration;
use tokio::sync::watch;

const SUBSCRIPTION_IDLE_TIMEOUT: Duration = Duration::from_secs(4 * 60);

#[derive(Clone)]
pub(super) struct EsploraSubscriptions {
    pub(super) wallet: wallet::BitcoinWallet,
}

impl EsploraSubscriptions {
    pub(super) async fn poll(self, tx: Box<dyn Watchable>, sender: watch::Sender<ScriptStatus>) {
        if self.drop_if_unwanted(tx.id(), &tx.script()).await {
            return;
        }
        bitcoin_wallet::poll_subscription(self, tx, sender, None, SUBSCRIPTION_IDLE_TIMEOUT).await;
    }
}

impl SubscriptionBackend for EsploraSubscriptions {
    type Instant = f64;

    async fn status_of(&self, tx: &dyn Watchable) -> Result<ScriptStatus> {
        let client = self.wallet.client();

        status_of_script(&client, tx).await
    }

    fn poll_interval(&self) -> Duration {
        Duration::from_secs(30)
    }

    async fn sleep(&self, duration: Duration) {
        swap_p2p::timer::sleep(duration).await
    }

    fn now(&self) -> f64 {
        js_sys::Date::now()
    }

    fn elapsed(&self, since: f64) -> Duration {
        Duration::from_millis((js_sys::Date::now() - since).max(0.0) as u64)
    }

    async fn drop_if_unwanted(&self, txid: Txid, script: &ScriptBuf) -> bool {
        self.wallet.with_subscriptions(|subscriptions| {
            let key = (txid, script.clone());

            if subscriptions
                .get(&key)
                .is_some_and(|sender| sender.receiver_count() > 0)
            {
                return false;
            }

            subscriptions.remove(&key);
            true
        })
    }
}
