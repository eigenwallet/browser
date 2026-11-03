use anyhow::Result;
use monero_interface::PublishTransaction;
use monero_oxide_wallet::transaction::{NotPruned, Transaction};
use std::sync::Arc;
use swap_bob::monero_wallet::{ConfirmationListener, MoneroWallet};
use swap_core::monero::primitives::{Amount, BlockHeight, PrivateViewKey, TxHash};

use crate::monero;

pub struct MoneroSysWallet(pub Arc<monero::Wallets>);

impl std::ops::Deref for MoneroSysWallet {
    type Target = monero::Wallets;

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

#[async_trait::async_trait]
impl MoneroWallet for MoneroSysWallet {
    async fn rpc_health_check(&self) -> Result<()> {
        monero::Wallets::rpc_health_check(self).await
    }

    async fn block_height(&self) -> Result<u64> {
        self.direct_rpc_block_height().await
    }

    async fn is_transaction_present(&self, tx_hash: &TxHash) -> Result<bool> {
        monero::Wallets::is_transaction_present(self, tx_hash).await
    }

    async fn publish_transaction(&self, tx: &Transaction<NotPruned>) -> Result<()> {
        self.rpc_client().await?.publish_transaction(tx).await?;

        Ok(())
    }

    async fn has_confirmed_double_spent(
        &self,
        tx: &Transaction<NotPruned>,
        restore_height: BlockHeight,
        required_confirmations: u64,
    ) -> Result<bool> {
        monero::Wallets::has_confirmed_double_spent(
            self,
            tx,
            restore_height,
            required_confirmations,
        )
        .await
    }

    async fn wait_until_confirmed(
        &self,
        tx_hash: &TxHash,
        confirmation_target: u64,
        listener: Option<ConfirmationListener>,
    ) -> Result<()> {
        let listener = listener.map(|listener| move |update| listener(update));

        monero::Wallets::wait_until_confirmed(self, tx_hash, confirmation_target, listener).await
    }

    async fn wait_for_incoming_transfer(
        &self,
        public_spend_key: monero_oxide_ext::PublicKey,
        private_view_key: PrivateViewKey,
        expected_amount: Amount,
        restore_height: BlockHeight,
    ) -> Result<TxHash> {
        monero::Wallets::wait_for_incoming_transfer(
            self,
            public_spend_key,
            private_view_key,
            expected_amount,
            restore_height,
        )
        .await
    }

    async fn verify_transfer(
        &self,
        tx_hash: &TxHash,
        public_spend_key: monero_oxide_ext::PublicKey,
        private_view_key: PrivateViewKey,
        expected_amount: Amount,
    ) -> Result<bool> {
        monero::Wallets::verify_transfer(
            self,
            tx_hash,
            public_spend_key,
            private_view_key,
            expected_amount,
        )
        .await
    }

    async fn largest_received_utxo(
        &self,
        tx_hash: &TxHash,
        public_spend_key: monero_oxide_ext::PublicKey,
        private_view_key: PrivateViewKey,
    ) -> Result<Option<Amount>> {
        monero::Wallets::largest_received_utxo(self, tx_hash, public_spend_key, private_view_key)
            .await
    }

    async fn main_address(&self) -> Result<monero_address::MoneroAddress> {
        self.main_wallet().await.main_address().await
    }

    async fn construct_sweep_to(
        &self,
        lock_tx_hash: &TxHash,
        spend_key: monero_oxide_ext::PrivateKey,
        view_key: PrivateViewKey,
        destinations: Vec<(monero_address::MoneroAddress, f64)>,
        inner_retry: Option<backoff::ExponentialBackoff>,
    ) -> Result<Transaction<NotPruned>> {
        monero::Wallets::construct_sweep_to(
            self,
            lock_tx_hash,
            spend_key,
            view_key,
            destinations,
            inner_retry,
        )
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
        monero::Wallets::construct_data_tx(
            self,
            funding_tx_hash,
            spend_key,
            view_key,
            destination,
            data,
            inner_retry,
        )
        .await
    }
}
