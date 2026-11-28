#[derive(Debug, thiserror::Error)]
pub enum LockFundsError {
    #[error("The wallet has no Bitcoin that a lock can spend")]
    NothingSpendable,
    #[error("The wallet can spend {available}, not the on-chain backup fee {backup_fee}")]
    BackupFeeTooHigh {
        available: Amount,
        backup_fee: Amount,
    },
    #[error("The wallet can spend {available}, not {lock}")]
    LockTooHigh { available: Amount, lock: Amount },
    #[error("The lock of {lock} needs a fee of {needed}, but only {rest} is left")]
    FeeTooHigh {
        lock: Amount,
        needed: Amount,
        rest: Amount,
    },
}

use crate::esplora::{self, EsploraError};
use crate::wallet;
use anyhow::{anyhow, bail, Context, Result};
use bdk_esplora::esplora_client;
use bdk_wallet::bitcoin::OutPoint;
use bdk_wallet::bitcoin::{
    Address, Amount, FeeRate, Network, Psbt, ScriptBuf, Transaction, Txid, Weight,
};
use bdk_wallet::{Balance, KeychainKind};
use bitcoin_wallet::primitives::{Confirmed, ScriptStatus, Subscription, Watchable};
use bitcoin_wallet::{
    bitcoin_address, dummy_drain, estimate_fee, max_giveable_from, weight_of_send_to,
    ApolloOutputShape, BitcoinWallet, SubscriptionBackend,
};
use moksha_protocol::Emitter;
use send_wrapper::SendWrapper;
use std::cell::RefCell;
use std::collections::HashSet;
use std::future::Future;
use std::rc::Rc;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::watch;

const SUBSCRIPTION_IDLE_TIMEOUT: Duration = Duration::from_secs(4 * 60);

const FEE_TARGET_BLOCK: u32 = 1;

const MAX_HISTORY_PAGES: usize = 10;

const HISTORY_PAGE_SIZE: usize = 25;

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
}

async fn fee_rate(client: &esplora::Client, target_block: u32) -> Result<FeeRate> {
    let estimates = client
        .fee_estimates()
        .await
        .context("Failed to fetch fee estimates from esplora")?;

    let Some(sat_per_vb) = esplora_client::convert_fee_rate(target_block as usize, estimates)
    else {
        tracing::debug!(
            target_block,
            "esplora has no fee estimate; using the minimum relay fee rate"
        );

        return Ok(FeeRate::BROADCAST_MIN);
    };

    if sat_per_vb <= 0.0 {
        bail!("esplora returned a fee rate of {sat_per_vb} sat/vbyte");
    }

    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let sat_per_kwu = (f64::from(sat_per_vb) * 250.0).ceil() as u64;
    Ok(FeeRate::from_sat_per_kwu(sat_per_kwu))
}

async fn estimate_fee_for_target(
    wallet: &wallet::BitcoinWallet,
    target_block: u32,
    weight: Weight,
    transfer_amount: Option<Amount>,
) -> Result<Amount> {
    let client = wallet.client();
    let fee_rate = fee_rate(&client, target_block).await?;

    estimate_fee(weight, transfer_amount, fee_rate, FeeRate::BROADCAST_MIN)
}

pub(crate) async fn status_fee_rate(wallet: &wallet::BitcoinWallet) -> Result<FeeRate> {
    let client = wallet.client();
    fee_rate(&client, FEE_TARGET_BLOCK).await
}

pub(crate) fn max_giveable_from_snapshot(
    dummy_max_giveable: Option<Amount>,
    weight: Weight,
    fee_rate: FeeRate,
) -> Result<(Amount, Amount)> {
    let fee = estimate_fee(weight, dummy_max_giveable, fee_rate, FeeRate::BROADCAST_MIN)?;

    Ok(max_giveable_from(dummy_max_giveable, fee))
}

pub async fn swap_lock_fee(
    wallet: &wallet::BitcoinWallet,
    network: Network,
    lock: Amount,
    change: Address,
    apollo: Option<(Address, Amount)>,
) -> Result<Amount> {
    use bdk_wallet::bitcoin::hashes::Hash;
    use bdk_wallet::bitcoin::WScriptHash;
    use swap_core::bitcoin::{TxLock, MAX_TX_LOCK_INPUTS};

    let fee_rate = status_fee_rate(wallet).await?;

    let (spendable, _) = wallet.with_wallet(|wallet| {
        dummy_drain(
            wallet,
            TxLock::script_size(),
            Some(MAX_TX_LOCK_INPUTS),
            None,
            &reserved(),
        )
    })??;
    let Some(available) = spendable else {
        bail!(LockFundsError::NothingSpendable);
    };
    let available = match &apollo {
        Some((_, tx_apollo_fee)) => {
            available
                .checked_sub(*tx_apollo_fee)
                .ok_or(LockFundsError::BackupFeeTooHigh {
                    available,
                    backup_fee: *tx_apollo_fee,
                })?
        }
        None => available,
    };

    let lock_address =
        Address::from_script(&ScriptBuf::new_p2wsh(&WScriptHash::all_zeros()), network)
            .context("Could not make the placeholder lock address")?;

    let needed_fee = |fee: Amount| -> Result<Amount> {
        let psbt = wallet.with_wallet(|w| match &apollo {
            Some((apollo_address, tx_apollo_fee)) => bitcoin_wallet::build_psbt_with_apollo_output(
                w,
                network,
                lock_address.clone(),
                lock,
                apollo_address.clone(),
                *tx_apollo_fee,
                fee,
                Some(change.clone()),
                Some(MAX_TX_LOCK_INPUTS),
                &reserved(),
            ),
            None => bitcoin_wallet::build_psbt(
                w,
                network,
                lock_address.clone(),
                lock,
                fee,
                Some(change.clone()),
                Some(MAX_TX_LOCK_INPUTS),
                &reserved(),
            ),
        })??;
        let weight = bitcoin_wallet::estimated_signed_p2wpkh_weight(&psbt.unsigned_tx);

        estimate_fee(weight, Some(lock), fee_rate, FeeRate::BROADCAST_MIN)
    };

    let mut fee = Amount::ZERO;
    for _ in 0..=MAX_TX_LOCK_INPUTS {
        let total = lock
            .checked_add(fee)
            .context("The lock amount and its fee overflow")?;
        if total > available {
            let rest = available
                .checked_sub(lock)
                .ok_or(LockFundsError::LockTooHigh { available, lock })?;
            let needed = needed_fee(rest)?;
            if needed > rest {
                bail!(LockFundsError::FeeTooHigh { lock, needed, rest });
            }

            return Ok(rest);
        }

        let needed = needed_fee(fee)?;
        if needed <= fee {
            return Ok(fee);
        }
        fee = needed;
    }

    bail!("The lock fee did not settle after {MAX_TX_LOCK_INPUTS} rounds")
}

pub struct LockAmountEstimate {
    pub entered: Amount,
    pub lock: Amount,
    pub fee: Amount,
    pub apollo_fee: Option<Amount>,
}

pub(crate) async fn apollo_fee(
    wallet: &wallet::BitcoinWallet,
    enable_apollo: bool,
) -> Result<Option<Amount>> {
    if !enable_apollo {
        return Ok(None);
    }
    let fee = estimate_fee_for_target(
        wallet,
        swap_bob::apollo::TX_APOLLO_TARGET_BLOCKS,
        swap_bob::apollo::tx_apollo_max_weight(),
        None,
    )
    .await
    .context("Could not estimate the on-chain backup fee")?;

    Ok(Some(fee))
}

pub(crate) fn apollo_output_shape(apollo_fee: Option<Amount>) -> Option<ApolloOutputShape> {
    use swap_core::bitcoin::TxLock;

    apollo_fee.map(|amount| ApolloOutputShape {
        script_size: P2WPKH_SCRIPT_SIZE,
        amount,
        change_script_size: TxLock::script_size(),
    })
}

const P2WPKH_SCRIPT_SIZE: usize = 22;

fn lock_weight(apollo_fee: Option<Amount>) -> Weight {
    use swap_core::bitcoin::TxLock;

    match apollo_fee {
        Some(_) => {
            TxLock::weight()
                + bdk_wallet::bitcoin::TxOut {
                    value: Amount::ZERO,
                    script_pubkey: ScriptBuf::from(vec![0u8; P2WPKH_SCRIPT_SIZE]),
                }
                .weight()
        }
        None => TxLock::weight(),
    }
}

pub async fn estimate_lock_amount(
    wallet: &wallet::BitcoinWallet,
    enable_apollo: bool,
    input: moksha_protocol::BitcoinLockAmountInput,
) -> Result<LockAmountEstimate> {
    use moksha_protocol::BitcoinLockAmountInput;

    let apollo_fee = apollo_fee(wallet, enable_apollo).await?;
    let weight = lock_weight(apollo_fee);
    let backup = apollo_fee.unwrap_or(Amount::ZERO);

    match input {
        BitcoinLockAmountInput::Entered { entered_sats } => {
            let entered = Amount::from_sat(entered_sats);
            let lock_fee =
                estimate_fee_for_target(wallet, FEE_TARGET_BLOCK, weight, Some(entered)).await?;
            let fee = lock_fee.checked_add(backup).context("The fees overflow")?;
            let lock = entered
                .checked_sub(fee)
                .context("The estimated fees exceed the entered amount")?;

            Ok(LockAmountEstimate {
                entered,
                lock,
                fee,
                apollo_fee,
            })
        }
        BitcoinLockAmountInput::Locked { lock_sats } => {
            let lock = Amount::from_sat(lock_sats);
            let lock_fee =
                estimate_fee_for_target(wallet, FEE_TARGET_BLOCK, weight, Some(lock)).await?;
            let fee = lock_fee.checked_add(backup).context("The fees overflow")?;
            let entered = lock
                .checked_add(fee)
                .context("The fee-inclusive Bitcoin amount exceeds the amount limit")?;

            Ok(LockAmountEstimate {
                entered,
                lock,
                fee,
                apollo_fee,
            })
        }
    }
}

async fn status_of_script(client: &esplora::Client, tx: &dyn Watchable) -> Result<ScriptStatus> {
    let (script, txid) = tx.script_and_txid();

    client
        .call("a script status", esplora::SCRIPT_STATUS, move |backend| {
            let script = script.clone();
            async move { walk_script_history(&backend, &script, txid).await }
        })
        .await
        .with_context(|| format!("Failed to determine the status of {txid}"))
}

async fn walk_script_history(
    client: &esplora::BackendClient,
    script: &ScriptBuf,
    txid: Txid,
) -> Result<ScriptStatus> {
    let mut last_seen = None;
    let mut status = None;

    for _ in 0..MAX_HISTORY_PAGES {
        let page = esplora::script_history(client, script, last_seen)
            .await
            .with_context(|| format!("Failed to fetch the history of the script of {txid}"))?;

        if let Some(entry) = page.iter().find(|entry| entry.txid == txid) {
            status = Some(entry.status.clone());
            break;
        }

        if page.len() < HISTORY_PAGE_SIZE {
            return Ok(ScriptStatus::Unseen);
        }

        let Some(last_confirmed) = page.iter().rev().find(|entry| entry.status.confirmed) else {
            return Ok(ScriptStatus::Unseen);
        };

        last_seen = Some(last_confirmed.txid);
    }

    let Some(status) = status else {
        bail!(
            "Could not determine the status of {txid}: its script has more than {MAX_HISTORY_PAGES} pages of history"
        );
    };

    if !status.confirmed {
        return Ok(ScriptStatus::InMempool);
    }

    let inclusion_height = status
        .block_height
        .with_context(|| format!("esplora called {txid} confirmed but gave no block height"))?;

    let latest_block = esplora::tip_height_of(client)
        .await
        .context("Failed to fetch the chain tip from esplora")?;

    Ok(ScriptStatus::Confirmed(
        Confirmed::from_inclusion_and_latest_block(inclusion_height, latest_block),
    ))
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

    tracing::info!(
        %txid, %kind,
        "Broadcasting timed out, but the backend already has the transaction",
    );

    Ok(())
}

#[derive(Clone)]
struct EsploraSubscriptions {
    wallet: wallet::BitcoinWallet,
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
            self.wallet
                .with_wallet(|wallet| bitcoin_wallet::sign_and_finalize(wallet, psbt))?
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

            if let Err(error) = client.broadcast(&transaction).await {
                resolve_ambiguous_broadcast(&client, &transaction, &kind, error).await?;
            }

            tracing::info!(%txid, %kind, "Published Bitcoin transaction");

            self.wallet.with_wallet(|wallet| {
                wallet.apply_unconfirmed_txs(vec![(transaction, moksha_time::now_secs())])
            })?;

            self.wallet
                .persist_staged()
                .await
                .context("Failed to record the broadcast transaction")?;

            if let Err(error) = self
                .wallet
                .report_balance(self.enable_apollo, self.emitter.as_ref())
                .await
            {
                tracing::warn!(%txid, "Could not report the balance after broadcasting: {error:#}");
            }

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

            tracing::info!(%txid, %kind, "Published Bitcoin transaction");

            self.wallet.with_wallet(|wallet| {
                wallet.apply_unconfirmed_txs(vec![(transaction, moksha_time::now_secs())])
            })?;
            self.wallet
                .persist_staged()
                .await
                .context("Failed to record the broadcast transaction")?;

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
                Err(error) => {
                    tracing::debug!(%txid, ?error, "Failed to get the initial status for a subscription. We won't notify the caller and will try again later.");
                    None
                }
            };

            let (sender, receiver) = watch::channel(ScriptStatus::Unseen);
            self.wallet.with_subscriptions(|subscriptions| {
                subscriptions.insert((txid, script), sender.clone())
            });

            wasm_bindgen_futures::spawn_local(bitcoin_wallet::poll_subscription(
                backend,
                tx,
                sender,
                initial_status,
                SUBSCRIPTION_IDLE_TIMEOUT,
            ));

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
