use crate::esplora::{self, EsploraError};
use crate::wallet;
use anyhow::{anyhow, Context, Result};
use bdk_wallet::bitcoin::OutPoint;
use bdk_wallet::bitcoin::{Address, Amount, FeeRate, Network, Psbt, Transaction, Txid, Weight};
use bdk_wallet::{Balance, KeychainKind};
use bitcoin_wallet::primitives::{ScriptStatus, Subscription, Watchable};
use bitcoin_wallet::{
    bitcoin_address, dummy_drain, max_giveable_from, weight_of_send_to, ApolloOutputShape,
    BitcoinWallet, SubscriptionBackend,
};
use fee::{estimate_fee_for_target, fee_rate};
use moksha_protocol::Emitter;
use script_status::status_of_script;
use send_wrapper::SendWrapper;
use std::cell::RefCell;
use std::collections::HashSet;
use std::future::Future;
use std::rc::Rc;
use std::sync::Arc;
use std::time::Duration;
use subscriptions::EsploraSubscriptions;
use tokio::sync::watch;
use tracing::Instrument;

pub(super) mod fee;
pub(super) mod lock_fee;
mod script_status;
mod subscriptions;

const SUBSCRIPTION_IDLE_TIMEOUT: Duration = Duration::from_secs(4 * 60);

const FEE_TARGET_BLOCK: u32 = 1;

thread_local! {
    static RESERVED: RefCell<HashSet<OutPoint>> = RefCell::new(HashSet::new());
}

pub(crate) fn reserved() -> HashSet<OutPoint> {
    RESERVED.with(|reserved| reserved.borrow().clone())
}

pub fn clear_reserved() {
    RESERVED.with(|reserved| reserved.borrow_mut().clear());
}

fn fenced<F: Future>(work: F) -> impl Future<Output = F::Output> + Send {
    SendWrapper::new(work)
}

pub fn handle(
    wallet: wallet::BitcoinWallet,
    enable_apollo: bool,
    env_config: &swap_env::env::Config,
    emitter: impl Emitter + 'static,
) -> Result<Arc<dyn BitcoinWallet>> {
    let wallet = BrowserWallet::new(
        wallet,
        enable_apollo,
        env_config.bitcoin_finality_confirmations,
        FEE_TARGET_BLOCK,
        emitter,
    )?;

    Ok(Arc::new(wallet))
}

#[derive(Clone)]
struct BrowserWallet {
    wallet: SendWrapper<wallet::BitcoinWallet>,
    enable_apollo: bool,
    network: Network,
    finality_confirmations: u32,
    target_block: u32,
    emitter: SendWrapper<Rc<dyn Emitter>>,
}

impl std::fmt::Debug for BrowserWallet {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("BrowserWallet")
            .field("network", &self.network)
            .field("finality_confirmations", &self.finality_confirmations)
            .field("target_block", &self.target_block)
            .finish_non_exhaustive()
    }
}

impl BrowserWallet {
    fn new(
        wallet: wallet::BitcoinWallet,
        enable_apollo: bool,
        finality_confirmations: u32,
        target_block: u32,
        emitter: impl Emitter + 'static,
    ) -> Result<Self> {
        let network = wallet.with_wallet(|wallet| wallet.network())?;

        Ok(Self {
            wallet: SendWrapper::new(wallet),
            enable_apollo,
            network,
            finality_confirmations,
            target_block,
            emitter: SendWrapper::new(Rc::new(emitter)),
        })
    }

    async fn estimate_fee_inner(
        &self,
        weight: Weight,
        transfer_amount: Option<Amount>,
    ) -> Result<Amount> {
        estimate_fee_for_target(&self.wallet, self.target_block, weight, transfer_amount).await
    }

    fn build_psbt(
        &self,
        address: Address,
        amount: Amount,
        spending_fee: Amount,
        change_override: Option<Address>,
        max_inputs: Option<usize>,
    ) -> Result<Psbt> {
        self.wallet.with_wallet(|wallet| {
            bitcoin_wallet::build_psbt(
                wallet,
                self.network,
                address,
                amount,
                spending_fee,
                change_override,
                max_inputs,
                &reserved(),
            )
        })?
    }

    async fn report_balance_after_broadcast(&self, kind: &str) {
        if self
            .wallet
            .report_balance(self.enable_apollo, self.emitter.as_ref())
            .await
            .is_err()
        {
            tracing::warn!(%kind, "Could not report the balance after broadcasting");
        }
    }
}

async fn resolve_ambiguous_broadcast(
    client: &esplora::Client,
    transaction: &Transaction,
    kind: &str,
    error: EsploraError,
) -> Result<()> {
    let txid = transaction.compute_txid();

    if !error.any_attempt_timed_out() {
        return Err(anyhow::Error::new(error))
            .with_context(|| format!("Failed to broadcast Bitcoin {kind} transaction {txid}"));
    }

    let status = status_of_script(client, transaction)
        .await
        .with_context(|| {
            format!(
                "Could not tell whether Bitcoin {kind} transaction {txid} was broadcast: its \
                 broadcast timed out and the check that would have settled it failed too"
            )
        })?;

    if !matches!(status, ScriptStatus::InMempool | ScriptStatus::Confirmed(_)) {
        return Err(anyhow::Error::new(error)).with_context(|| {
            format!(
                "Broadcasting Bitcoin {kind} transaction {txid} timed out, and the backend does \
                 not have it"
            )
        });
    }

    Ok(())
}

#[async_trait::async_trait]
impl BitcoinWallet for BrowserWallet {
    async fn balance(&self) -> Result<Amount> {
        fenced(async move { self.wallet.with_wallet(|wallet| wallet.balance().total()) }).await
    }

    async fn balance_info(&self) -> Result<Balance> {
        fenced(async move { self.wallet.with_wallet(|wallet| wallet.balance()) }).await
    }

    async fn new_address(&self) -> Result<Address> {
        fenced(async move {
            let address = self
                .wallet
                .with_wallet(|wallet| wallet.next_unused_address(KeychainKind::External).address)?;

            self.wallet
                .persist_staged()
                .await
                .context("Failed to record the revealed address")?;

            Ok(address)
        })
        .await
    }

    async fn send_to_address(
        &self,
        address: Address,
        amount: Amount,
        spending_fee: Amount,
        change_override: Option<Address>,
        max_inputs: Option<usize>,
    ) -> Result<Psbt> {
        fenced(async move {
            self.build_psbt(address, amount, spending_fee, change_override, max_inputs)
        })
        .await
    }

    async fn send_to_address_dynamic_fee(
        &self,
        address: Address,
        amount: Amount,
        change_override: Option<Address>,
        max_inputs: Option<usize>,
    ) -> Result<Psbt> {
        fenced(async move {
            let address = bitcoin_address::revalidate_network(address, self.network)?;

            let weight = self.wallet.with_wallet(|wallet| {
                weight_of_send_to(
                    wallet,
                    address.script_pubkey(),
                    amount,
                    max_inputs,
                    &reserved(),
                )
            })??;

            let fee = self.estimate_fee_inner(weight, Some(amount)).await?;

            self.build_psbt(address, amount, fee, change_override, max_inputs)
        })
        .await
    }

    async fn send_to_address_with_apollo_output(
        &self,
        address: Address,
        amount: Amount,
        apollo_address: Address,
        tx_apollo_fee: Amount,
        spending_fee: Amount,
        change_override: Option<Address>,
        max_inputs: Option<usize>,
    ) -> Result<Psbt> {
        fenced(async move {
            self.wallet.with_wallet(|wallet| {
                bitcoin_wallet::build_psbt_with_apollo_output(
                    wallet,
                    self.network,
                    address,
                    amount,
                    apollo_address,
                    tx_apollo_fee,
                    spending_fee,
                    change_override,
                    max_inputs,
                    &reserved(),
                )
            })?
        })
        .await
    }

    async fn is_transaction_conflicted(&self, txid: Txid, min_confirmations: u32) -> Result<bool> {
        fenced(async move {
            self.wallet.with_wallet(|wallet| {
                bitcoin_wallet::is_transaction_conflicted(wallet, txid, min_confirmations)
            })?
        })
        .await
    }

    fn reserve_outpoints(&self, outpoints: Vec<OutPoint>) {
        RESERVED.with(|reserved| reserved.borrow_mut().extend(outpoints));
    }

    fn release_outpoint(&self, outpoint: &OutPoint) {
        RESERVED.with(|reserved| reserved.borrow_mut().remove(outpoint));
    }

    async fn wallet_spending_transactions(&self) -> Result<Vec<Arc<Transaction>>> {
        fenced(async move {
            self.wallet
                .with_wallet(|wallet| bitcoin_wallet::wallet_spending_transactions(wallet))
        })
        .await
    }

    async fn sweep_balance_to_address_dynamic_fee(&self, address: Address) -> Result<Psbt> {
        fenced(async move {
            let (max_giveable, fee) = self
                .max_giveable_inner(address.script_pubkey().len(), None, None)
                .await?;

            self.build_psbt(address, max_giveable, fee, None, None)
        })
        .await
    }

    async fn sign_and_finalize(&self, psbt: Psbt) -> Result<Transaction> {
        fenced(async move {
            let fee = psbt.fee();
            let transaction = self
                .wallet
                .with_wallet(|wallet| bitcoin_wallet::sign_and_finalize(wallet, psbt))??;
            if let Ok(fee) = fee {
                tracing::info!(
                    fee_rate_sat_per_vb_ceil = fee.to_sat().div_ceil(transaction.vsize() as u64),
                    "Signed Bitcoin transaction"
                );
            }
            Ok(transaction)
        })
        .await
    }

    fn prove_utxo_ownership(
        &self,
        psbt: &Psbt,
        challenge: utxo_ownership_proof::Challenge,
    ) -> Result<Vec<utxo_ownership_proof::OwnershipProof>> {
        self.wallet.prove_utxo_ownership(psbt, challenge)
    }

    async fn ensure_broadcasted(
        &self,
        transaction: Transaction,
        kind: &str,
    ) -> Result<(Txid, Subscription)> {
        let kind = kind.to_string();

        fenced(async move {
            let txid = transaction.compute_txid();
            let client = self.wallet.client();

            let status = status_of_script(&client, &transaction).await?;

            if matches!(status, ScriptStatus::InMempool | ScriptStatus::Confirmed(_)) {
                let subscription = self.subscribe_to(Box::new(transaction)).await;
                return Ok((txid, subscription));
            }

            let subscription = self
                .subscribe_to(Box::new((
                    txid,
                    transaction.output[0].script_pubkey.clone(),
                )))
                .await;

            match client.broadcast(&transaction).await {
                Ok(()) => tracing::info!(%kind, "Published Bitcoin transaction"),
                Err(error) => {
                    resolve_ambiguous_broadcast(&client, &transaction, &kind, error).await?;
                    tracing::info!(%kind, "Found Bitcoin transaction after broadcast timeout");
                }
            }

            self.wallet.with_wallet(|wallet| {
                wallet.apply_unconfirmed_txs(vec![(transaction, moksha_time::now_secs())])
            })?;

            self.wallet
                .persist_staged()
                .await
                .context("Failed to record the broadcast transaction")?;
            self.report_balance_after_broadcast(&kind).await;

            Ok((txid, subscription))
        })
        .await
    }

    async fn broadcast(
        &self,
        transaction: Transaction,
        kind: &str,
    ) -> Result<(Txid, Subscription)> {
        let subscription = self
            .subscribe_to(Box::new((
                transaction.compute_txid(),
                transaction.output[0].script_pubkey.clone(),
            )))
            .await;
        let txid = self
            .broadcast_without_subscription(transaction, kind)
            .await?;

        Ok((txid, subscription))
    }

    async fn broadcast_without_subscription(
        &self,
        transaction: Transaction,
        kind: &str,
    ) -> Result<Txid> {
        let kind = kind.to_string();

        fenced(async move {
            let txid = transaction.compute_txid();
            let client = self.wallet.client();

            client
                .broadcast(&transaction)
                .await
                .with_context(|| format!("Failed to publish the {kind} transaction {txid}"))?;

            tracing::info!(%kind, "Published Bitcoin transaction");

            self.wallet.with_wallet(|wallet| {
                wallet.apply_unconfirmed_txs(vec![(transaction, moksha_time::now_secs())])
            })?;
            self.wallet
                .persist_staged()
                .await
                .context("Failed to record the broadcast transaction")?;
            self.report_balance_after_broadcast(&kind).await;

            Ok(txid)
        })
        .await
    }

    async fn sync(&self) -> Result<()> {
        fenced(self.wallet.sync()).await
    }

    async fn health_check(&self) -> Result<()> {
        fenced(async move {
            self.wallet
                .client()
                .agreed_tip_height(2)
                .await
                .context("Bitcoin wallet failed to reach the esplora backend")?;

            Ok(())
        })
        .await
    }

    async fn subscribe_to(&self, tx: Box<dyn Watchable>) -> Subscription {
        let finality_confirmations = self.finality_confirmations;

        fenced(async move {
            let txid = tx.id();
            let script = tx.script();

            if let Some(receiver) = self.wallet.with_subscriptions(|subscriptions| {
                subscriptions
                    .get(&(txid, script.clone()))
                    .map(|sender| sender.subscribe())
            }) {
                return Subscription::new(receiver, finality_confirmations, txid);
            }

            let backend = EsploraSubscriptions {
                wallet: (*self.wallet).clone(),
            };
            let initial_status = match backend.status_of(&*tx).await {
                Ok(status) => Some(status),
                Err(_) => {
                    tracing::debug!("Initial Bitcoin transaction status unavailable, retrying");
                    None
                }
            };

            let (sender, receiver) = watch::channel(ScriptStatus::Unseen);
            self.wallet.with_subscriptions(|subscriptions| {
                subscriptions.insert((txid, script), sender.clone())
            });

            wasm_bindgen_futures::spawn_local(
                bitcoin_wallet::poll_subscription(
                    backend,
                    tx,
                    sender,
                    initial_status,
                    SUBSCRIPTION_IDLE_TIMEOUT,
                )
                .instrument(tracing::debug_span!("BitcoinWalletSubscription")),
            );

            Subscription::new(receiver, finality_confirmations, txid)
        })
        .await
    }

    async fn status_of_script(&self, tx: &dyn Watchable) -> Result<ScriptStatus> {
        fenced(async move {
            let client = self.wallet.client();

            status_of_script(&client, tx).await
        })
        .await
    }

    async fn get_raw_transaction(&self, txid: Txid) -> Result<Option<Arc<Transaction>>> {
        const AGREEING_BACKENDS_FOR_ABSENCE: usize = 2;

        fenced(async move {
            let transaction = self
                .wallet
                .client()
                .raw_transaction_quorum(txid, AGREEING_BACKENDS_FOR_ABSENCE)
                .await
                .with_context(|| format!("Could not get raw tx with id: {txid}"))?;

            Ok(transaction.map(Arc::new))
        })
        .await
    }

    async fn max_giveable_with_optional_apollo(
        &self,
        locking_script_size: usize,
        max_inputs: Option<usize>,
        apollo: Option<ApolloOutputShape>,
    ) -> Result<(Amount, Amount)> {
        fenced(async move {
            self.max_giveable_inner(locking_script_size, max_inputs, apollo)
                .await
        })
        .await
    }

    async fn estimate_fee_for_target(&self, weight: Weight, target_block: u32) -> Result<Amount> {
        fenced(
            async move { estimate_fee_for_target(&self.wallet, target_block, weight, None).await },
        )
        .await
    }

    async fn estimate_fee(
        &self,
        weight: Weight,
        transfer_amount: Option<Amount>,
    ) -> Result<Amount> {
        fenced(async move { self.estimate_fee_inner(weight, transfer_amount).await }).await
    }

    async fn swap_fee_rate(&self) -> Result<FeeRate> {
        fenced(async move {
            let client = self.wallet.client();
            Ok(fee_rate(&client, self.target_block)
                .await?
                .max(FeeRate::BROADCAST_MIN))
        })
        .await
    }

    fn network(&self) -> Network {
        self.network
    }

    fn finality_confirmations(&self) -> u32 {
        self.finality_confirmations
    }

    async fn wallet_export(&self, role: &str) -> Result<bdk_wallet::export::FullyNodedExport> {
        let label = format!("{role}-{}", self.network);

        fenced(async move {
            self.wallet.with_wallet(|wallet| {
                bdk_wallet::export::FullyNodedExport::export_wallet(wallet, &label, true)
                    .map_err(|e| anyhow!("Failed to export the wallet: {e}"))
            })?
        })
        .await
    }
}

impl BrowserWallet {
    async fn max_giveable_inner(
        &self,
        locking_script_size: usize,
        max_inputs: Option<usize>,
        apollo: Option<ApolloOutputShape>,
    ) -> Result<(Amount, Amount)> {
        let (dummy_max_giveable, dummy_weight) = self.wallet.with_wallet(|wallet| {
            dummy_drain(wallet, locking_script_size, max_inputs, apollo, &reserved())
        })??;

        let fee = self
            .estimate_fee_inner(dummy_weight, dummy_max_giveable)
            .await?;

        Ok(max_giveable_from(dummy_max_giveable, fee))
    }
}
