use anyhow::{Context, Result, anyhow};
use monero_oxide_wallet::interface::{
    ProvidesBlockchainMeta, ProvidesDecoys, ProvidesFeeRates, ProvidesScannableBlocks,
    ProvidesTransactions,
};
use monero_oxide_wallet::transaction::{NotPruned, Transaction};
use monero_wallet_ng::rpc::{IsKeyImageSpent, ProvidesTransactionStatus, TransactionStatus};
use monero_wallet_ng::{confirmations, scanner, sweep, verify};
use std::sync::Arc;
use std::time::Duration;
use swap_core::monero::primitives::{Amount, BlockHeight, PrivateViewKey, TxHash};
use zeroize::Zeroizing;

pub const POLL_INTERVAL: Duration = Duration::from_secs(10);

pub type ConfirmationListener = Arc<dyn Fn((TxHash, u64, u64)) + Send + Sync>;

#[async_trait::async_trait]
pub trait MoneroWallet: Send + Sync + 'static {
    async fn rpc_health_check(&self) -> Result<()>;

    async fn block_height(&self) -> Result<u64>;

    async fn is_transaction_present(&self, tx_hash: &TxHash) -> Result<bool>;

    async fn publish_transaction(&self, tx: &Transaction<NotPruned>) -> Result<()>;

    async fn has_confirmed_double_spent(
        &self,
        tx: &Transaction<NotPruned>,
        restore_height: BlockHeight,
        required_confirmations: u64,
    ) -> Result<bool>;

    async fn wait_until_confirmed(
        &self,
        tx_hash: &TxHash,
        confirmation_target: u64,
        listener: Option<ConfirmationListener>,
    ) -> Result<()>;

    async fn wait_for_incoming_transfer(
        &self,
        public_spend_key: monero_oxide_ext::PublicKey,
        private_view_key: PrivateViewKey,
        expected_amount: Amount,
        restore_height: BlockHeight,
    ) -> Result<TxHash>;

    async fn verify_transfer(
        &self,
        tx_hash: &TxHash,
        public_spend_key: monero_oxide_ext::PublicKey,
        private_view_key: PrivateViewKey,
        expected_amount: Amount,
    ) -> Result<bool>;

    async fn largest_received_utxo(
        &self,
        tx_hash: &TxHash,
        public_spend_key: monero_oxide_ext::PublicKey,
        private_view_key: PrivateViewKey,
    ) -> Result<Option<Amount>>;

    async fn main_address(&self) -> Result<monero_address::MoneroAddress>;

    async fn construct_sweep_to(
        &self,
        lock_tx_hash: &TxHash,
        spend_key: monero_oxide_ext::PrivateKey,
        view_key: PrivateViewKey,
        destinations: Vec<(monero_address::MoneroAddress, f64)>,
        inner_retry: Option<backoff::ExponentialBackoff>,
    ) -> Result<Transaction<NotPruned>>;

    async fn construct_data_tx(
        &self,
        funding_tx_hash: &TxHash,
        spend_key: monero_oxide_ext::PrivateKey,
        view_key: PrivateViewKey,
        destination: monero_address::MoneroAddress,
        data: Vec<Vec<u8>>,
        inner_retry: Option<backoff::ExponentialBackoff>,
    ) -> Result<Transaction<NotPruned>>;
}

pub fn tx_hash_to_bytes(tx_hash: &TxHash) -> Result<[u8; 32]> {
    let bytes = hex::decode(&tx_hash.0)
        .with_context(|| format!("Monero transaction id {tx_hash} is not hex"))?;

    bytes.try_into().map_err(|bytes: Vec<u8>| {
        anyhow!(
            "Monero transaction id {tx_hash} is {} bytes, not 32",
            bytes.len()
        )
    })
}

pub async fn block_height(provider: impl ProvidesBlockchainMeta) -> Result<u64> {
    let height = provider
        .latest_block_number()
        .await
        .context("Failed to get block height from daemon")?;

    Ok(height as u64)
}

pub async fn is_transaction_present(
    provider: impl ProvidesTransactionStatus,
    tx_hash: &TxHash,
) -> Result<bool> {
    let tx_id = tx_hash_to_bytes(tx_hash)?;

    let status = provider
        .transaction_status(tx_id)
        .await
        .context("Failed to query Monero transaction status")?;

    Ok(!matches!(status, TransactionStatus::Unknown))
}

pub async fn has_confirmed_double_spent(
    provider: &(impl IsKeyImageSpent + ProvidesBlockchainMeta + ProvidesScannableBlocks),
    tx: &Transaction<NotPruned>,
    restore_height: BlockHeight,
    required_confirmations: u64,
) -> Result<bool> {
    monero_wallet_ng::double_spend::has_confirmed_double_spent(
        provider,
        tx,
        restore_height.height,
        required_confirmations,
    )
    .await
}

pub async fn wait_until_confirmed(
    provider: impl ProvidesTransactionStatus + ProvidesBlockchainMeta + Send + 'static,
    tx_hash: &TxHash,
    confirmation_target: u64,
    listener: Option<impl Fn((TxHash, u64, u64))>,
) -> Result<()> {
    let tx_id = tx_hash_to_bytes(tx_hash)?;
    let subscription = confirmations::subscribe(provider, tx_id, POLL_INTERVAL);

    subscription
        .wait_until(|status| {
            let current = status.confirmations();

            if let Some(ref listener) = listener {
                listener((tx_hash.clone(), current, confirmation_target));
            }

            tracing::debug!(
                confirmations = current,
                target = confirmation_target,
                "Monero transaction confirmation status update"
            );

            status.has_confirmations(confirmation_target)
        })
        .await
        .context("Subscription closed before reaching target confirmations")?;

    tracing::debug!(
        tx_hash = %tx_hash.0,
        "Monero transaction fully confirmed"
    );

    Ok(())
}

pub async fn wait_for_incoming_transfer(
    provider: impl ProvidesScannableBlocks + ProvidesBlockchainMeta + Send + 'static,
    public_spend_key: monero_oxide_ext::PublicKey,
    private_view_key: PrivateViewKey,
    expected_amount: Amount,
    restore_height: BlockHeight,
) -> Result<TxHash> {
    let label = scanner::ScanJobLabel::new(
        "Monero lock",
        format!("Watching for an incoming {expected_amount} from block {restore_height}"),
    );

    let public_spend_key = public_spend_key.decompress();
    let private_view_key = Zeroizing::new(private_view_key.0.scalar);

    let expected_amount = expected_amount.as_pico();
    let restore_height = restore_height.height as usize;

    let mut subscription = scanner::naive_scanner(
        provider,
        public_spend_key,
        private_view_key,
        restore_height,
        POLL_INTERVAL,
        label,
    )
    .context("Failed to create scanner")?;

    let output = subscription
        .wait_until(|output| output.commitment().amount == expected_amount)
        .await
        .context("Scanner subscription closed before finding output")?;

    let tx_hash = hex::encode(output.transaction());

    tracing::debug!(
        %tx_hash,
        amount = expected_amount,
        "Found incoming transfer with expected amount"
    );

    Ok(TxHash(tx_hash))
}

pub async fn verify_transfer(
    provider: impl ProvidesTransactions,
    tx_hash: &TxHash,
    public_spend_key: monero_oxide_ext::PublicKey,
    private_view_key: PrivateViewKey,
    expected_amount: Amount,
) -> Result<bool> {
    let tx_id = tx_hash_to_bytes(tx_hash)?;
    let public_spend_key = public_spend_key.decompress();
    let private_view_key = Zeroizing::new(private_view_key.0.scalar);
    let expected_amount = expected_amount.as_pico();

    verify::verify_transfer(
        &provider,
        tx_id,
        public_spend_key,
        private_view_key,
        expected_amount,
    )
    .await
    .context("Failed to verify transfer")
}

pub async fn largest_received_utxo(
    provider: impl ProvidesTransactions,
    tx_hash: &TxHash,
    public_spend_key: monero_oxide_ext::PublicKey,
    private_view_key: PrivateViewKey,
) -> Result<Option<Amount>> {
    let tx_id = tx_hash_to_bytes(tx_hash)?;
    let public_spend_key = public_spend_key.decompress();
    let private_view_key = Zeroizing::new(private_view_key.0.scalar);

    let amount =
        verify::largest_received_utxo(&provider, tx_id, public_spend_key, private_view_key)
            .await
            .context("Failed to scan transaction for received amount")?;

    Ok(amount.map(Amount::from_pico))
}

pub async fn construct_sweep_to(
    provider: impl SweepProvider,
    lock_tx_hash: &TxHash,
    spend_key: monero_oxide_ext::PrivateKey,
    view_key: PrivateViewKey,
    destinations: Vec<(monero_address::MoneroAddress, f64)>,
    inner_retry: Option<backoff::ExponentialBackoff>,
) -> Result<Transaction<NotPruned>> {
    let tx_id = tx_hash_to_bytes(lock_tx_hash)?;

    let spend_scalar = Zeroizing::new(spend_key.scalar);
    let view_scalar = Zeroizing::new(view_key.0.scalar);

    sweep::construct_sweep_tx_to(
        provider,
        spend_scalar,
        view_scalar,
        tx_id,
        destinations,
        inner_retry,
    )
    .await
    .context("Failed to construct sweep transaction to destinations")
}

pub async fn construct_data_tx(
    provider: impl SweepProvider,
    funding_tx_hash: &TxHash,
    spend_key: monero_oxide_ext::PrivateKey,
    view_key: PrivateViewKey,
    destination: monero_address::MoneroAddress,
    data: Vec<Vec<u8>>,
    inner_retry: Option<backoff::ExponentialBackoff>,
) -> Result<Transaction<NotPruned>> {
    let tx_id = tx_hash_to_bytes(funding_tx_hash)?;

    let spend_scalar = Zeroizing::new(spend_key.scalar);
    let view_scalar = Zeroizing::new(view_key.0.scalar);

    sweep::construct_data_tx(
        provider,
        spend_scalar,
        view_scalar,
        tx_id,
        destination,
        data,
        inner_retry,
    )
    .await
    .context("Failed to construct data transaction")
}

pub trait SweepProvider:
    ProvidesScannableBlocks
    + ProvidesBlockchainMeta
    + ProvidesDecoys
    + ProvidesFeeRates
    + ProvidesTransactionStatus
    + Send
    + Sync
{
}

impl<P> SweepProvider for P where
    P: ProvidesScannableBlocks
        + ProvidesBlockchainMeta
        + ProvidesDecoys
        + ProvidesFeeRates
        + ProvidesTransactionStatus
        + Send
        + Sync
{
}
