use crate::channel::MoneroNodeUrl;
use crate::monero_rpc::FetchTransport;
use anyhow::{Context, Result};
use moksha_monero_balancer::Balanced;
use monero_daemon_rpc::MoneroDaemon;
use monero_interface::PublishTransaction;
use monero_oxide_wallet::transaction::{NotPruned, Transaction};
use send_wrapper::SendWrapper;
use std::future::Future;
use swap_bob::monero_wallet::{self as ops, ConfirmationListener, MoneroWallet};
use swap_core::monero::primitives::{Amount, BlockHeight, PrivateViewKey, TxHash};

pub struct BrowserMoneroWallet {
    daemon: MoneroDaemon<Balanced<FetchTransport>>,
    main_address: monero_address::MoneroAddress,
}

impl BrowserMoneroWallet {
    pub async fn connect(
        nodes: &[MoneroNodeUrl],
        main_address: monero_address::MoneroAddress,
    ) -> Result<Self> {
        let nodes: Vec<String> = nodes.iter().map(|node| node.as_str().to_owned()).collect();

        Ok(Self {
            daemon: crate::monero_rpc::connect(&nodes).await?,
            main_address,
        })
    }

    fn with_daemon<F, T>(
        &self,
        work: impl FnOnce(MoneroDaemon<Balanced<FetchTransport>>) -> F,
    ) -> impl Future<Output = Result<T>> + Send
    where
        F: Future<Output = Result<T>>,
    {
        SendWrapper::new(work(self.daemon.clone()))
    }
}

#[async_trait::async_trait]
impl MoneroWallet for BrowserMoneroWallet {
    async fn rpc_health_check(&self) -> Result<()> {
        self.block_height()
            .await
            .context("Monero daemon RPC health check failed")?;

        Ok(())
    }

    async fn block_height(&self) -> Result<u64> {
        self.with_daemon(|daemon| ops::block_height(daemon)).await
    }

    async fn is_transaction_present(&self, tx_hash: &TxHash) -> Result<bool> {
        let tx_hash = tx_hash.clone();

        self.with_daemon(
            |daemon| async move { ops::is_transaction_present(daemon, &tx_hash).await },
        )
        .await
    }

    async fn publish_transaction(&self, tx: &Transaction<NotPruned>) -> Result<()> {
        let tx = tx.clone();

        self.with_daemon(|daemon| async move {
            daemon
                .publish_transaction(&tx)
                .await
                .context("Failed to publish Monero transaction")?;

            Ok(())
        })
        .await
    }

    async fn has_confirmed_double_spent(
        &self,
        tx: &Transaction<NotPruned>,
        restore_height: BlockHeight,
        required_confirmations: u64,
    ) -> Result<bool> {
        let tx = tx.clone();

        self.with_daemon(|daemon| async move {
            ops::has_confirmed_double_spent(&daemon, &tx, restore_height, required_confirmations)
                .await
        })
        .await
    }

    async fn wait_until_confirmed(
        &self,
        tx_hash: &TxHash,
        confirmation_target: u64,
        listener: Option<ConfirmationListener>,
    ) -> Result<()> {
        let tx_hash = tx_hash.clone();

        self.with_daemon(|daemon| async move {
            ops::wait_until_confirmed(daemon, &tx_hash, confirmation_target, listener.as_deref())
                .await
        })
        .await
    }

    async fn wait_for_incoming_transfer(
        &self,
        public_spend_key: monero_oxide_ext::PublicKey,
        private_view_key: PrivateViewKey,
        expected_amount: Amount,
        restore_height: BlockHeight,
    ) -> Result<TxHash> {
        self.with_daemon(|daemon| {
            ops::wait_for_incoming_transfer(
                daemon,
                public_spend_key,
                private_view_key,
                expected_amount,
                restore_height,
            )
        })
        .await
    }

    async fn verify_transfer(
        &self,
        tx_hash: &TxHash,
        public_spend_key: monero_oxide_ext::PublicKey,
        private_view_key: PrivateViewKey,
        expected_amount: Amount,
    ) -> Result<bool> {
        let tx_hash = tx_hash.clone();

        self.with_daemon(|daemon| async move {
            ops::verify_transfer(
                daemon,
                &tx_hash,
                public_spend_key,
                private_view_key,
                expected_amount,
            )
            .await
        })
        .await
    }

    async fn largest_received_utxo(
        &self,
        tx_hash: &TxHash,
        public_spend_key: monero_oxide_ext::PublicKey,
        private_view_key: PrivateViewKey,
    ) -> Result<Option<Amount>> {
        let tx_hash = tx_hash.clone();

        self.with_daemon(|daemon| async move {
            ops::largest_received_utxo(daemon, &tx_hash, public_spend_key, private_view_key).await
        })
        .await
    }

    async fn main_address(&self) -> Result<monero_address::MoneroAddress> {
        Ok(self.main_address)
    }

    async fn construct_sweep_to(
        &self,
        lock_tx_hash: &TxHash,
        spend_key: monero_oxide_ext::PrivateKey,
        view_key: PrivateViewKey,
        destinations: Vec<(monero_address::MoneroAddress, f64)>,
        inner_retry: Option<backoff::ExponentialBackoff>,
    ) -> Result<Transaction<NotPruned>> {
        let lock_tx_hash = lock_tx_hash.clone();

        self.with_daemon(|daemon| async move {
            ops::construct_sweep_to(
                daemon,
                &lock_tx_hash,
                spend_key,
                view_key,
                destinations,
                inner_retry,
            )
            .await
        })
        .await
    }

    async fn construct_data_tx(
        &self,
        funding_tx_hash: &TxHash,
        spend_key: monero_oxide_ext::PrivateKey,
        view_key: PrivateViewKey,
        destination: monero_address::MoneroAddress,
        data: Vec<Vec<u8>>,
        inner_retry: Option<backoff::ExponentialBackoff>,
    ) -> Result<Transaction<NotPruned>> {
        let funding_tx_hash = funding_tx_hash.clone();

        self.with_daemon(|daemon| async move {
            ops::construct_data_tx(
                daemon,
                &funding_tx_hash,
                spend_key,
                view_key,
                destination,
                data,
                inner_retry,
            )
            .await
        })
        .await
    }
}
