use crate::esplora;
use anyhow::{bail, Context, Result};
use bdk_wallet::bitcoin::bip32::Xpriv;
use bdk_wallet::bitcoin::{Address, Amount, Network, OutPoint, ScriptBuf, Txid, Weight};
use bdk_wallet::chain::tx_graph::CalculateFeeError;
use bdk_wallet::chain::ChainPosition;
use bdk_wallet::coin_selection::InsufficientFunds;
use bdk_wallet::error::CreateTxError;
use bdk_wallet::template::Bip84;
use bdk_wallet::{ChangeSet, KeychainKind, Wallet};
use bitcoin_wallet::primitives::ScriptStatus;
use moksha_protocol::{
    BitcoinWalletStatus, Emitter, EngineEvent, WalletTransaction, WalletTransactionConfirmation,
    WalletTransactionSwap,
};
use std::cell::RefCell;
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use swap_core::bitcoin::{TxLock, MAX_TX_LOCK_INPUTS};
use tokio::sync::watch;

const STOP_GAP: usize = 20;

const PARALLEL_REQUESTS: usize = 5;

type Unsaved = HashMap<String, ChangeSet>;

thread_local! {
    static UNSAVED: Rc<futures::lock::Mutex<Unsaved>> = Rc::default();
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SeedOrigin {
    Generated,
    Provided,
}

#[derive(Clone)]
pub struct BitcoinWallet(Rc<Inner>);

struct Inner {
    wallet: RefCell<Wallet>,
    master: Xpriv,
    client: esplora::Client,
    cache_key: String,
    subscriptions: RefCell<HashMap<(Txid, ScriptBuf), watch::Sender<ScriptStatus>>>,
    funds_updates: watch::Sender<()>,
    requires_full_scan: bool,
}

impl BitcoinWallet {
    pub fn funds_updates(&self) -> watch::Receiver<()> {
        self.0.funds_updates.subscribe()
    }

    pub fn network(&self) -> Result<Network> {
        Ok(self
            .0
            .wallet
            .try_borrow()
            .context("The Bitcoin wallet is already borrowed")?
            .network())
    }

    fn borrow_wallet(&self) -> Result<std::cell::RefMut<'_, Wallet>> {
        self.0
            .wallet
            .try_borrow_mut()
            .context("The Bitcoin wallet is already borrowed")
    }

    pub(crate) fn with_wallet<R>(&self, f: impl FnOnce(&mut Wallet) -> R) -> Result<R> {
        let mut wallet = self.borrow_wallet()?;

        Ok(f(&mut wallet))
    }

    pub fn first_address(&self) -> Result<Address> {
        self.with_wallet(|wallet| wallet.peek_address(KeychainKind::External, 0).address)
    }

    pub(crate) fn prove_utxo_ownership(
        &self,
        psbt: &bdk_wallet::bitcoin::Psbt,
        challenge: utxo_ownership_proof::Challenge,
    ) -> Result<Vec<utxo_ownership_proof::OwnershipProof>> {
        bitcoin_wallet::prove_utxo_ownership(&self.0.master, psbt, challenge)
    }

    pub fn can_spend_inputs(&self, transaction: &bdk_wallet::bitcoin::Psbt) -> Result<bool> {
        let reserved = crate::btc_wallet::reserved();

        self.with_wallet(|wallet| inputs_spendable(wallet, &reserved, transaction))
    }

    pub(crate) fn with_subscriptions<R>(
        &self,
        f: impl FnOnce(&mut HashMap<(Txid, ScriptBuf), watch::Sender<ScriptStatus>>) -> R,
    ) -> R {
        f(&mut self.0.subscriptions.borrow_mut())
    }

    pub(crate) fn client(&self) -> esplora::Client {
        self.0.client.clone()
    }
}

impl BitcoinWallet {
    pub async fn open(
        seed: &[u8; 64],
        cache_key: String,
        network: Network,
        esplora_urls: impl IntoIterator<Item = String>,
        origin: SeedOrigin,
    ) -> Result<Self> {
        let master = Xpriv::new_master(network, seed).context("Failed to derive the master key")?;

        let stored = wallet_changeset(&cache_key).await?;

        let seen_before = stored.is_some();
        let scanned = seen_before
            && moksha_store::cache::get(&full_scan_marker_key(&cache_key))
                .await
                .context("Failed to read the full scan marker")?
                .is_some();
        if origin == SeedOrigin::Generated {
            mark_full_scan(&cache_key).await?;
        }

        let wallet = match stored {
            Some(changeset) => {
                tracing::info!("Found stored chain data for this wallet, skipping a full rescan");
                Wallet::load()
                    .descriptor(
                        KeychainKind::External,
                        Some(Bip84(master, KeychainKind::External)),
                    )
                    .descriptor(
                        KeychainKind::Internal,
                        Some(Bip84(master, KeychainKind::Internal)),
                    )
                    .extract_keys()
                    .check_network(network)
                    .load_wallet_no_persist(changeset)
                    .context("Failed to load the stored wallet")?
                    .context("The stored wallet data did not match this mnemonic")?
            }
            None => Wallet::create(
                Bip84(master, KeychainKind::External),
                Bip84(master, KeychainKind::Internal),
            )
            .network(network)
            .create_wallet_no_persist()
            .context("Failed to create the wallet")?,
        };

        let client =
            esplora::connect(esplora_urls).context("Failed to create the Esplora balancer")?;

        Ok(Self(Rc::new(Inner {
            wallet: RefCell::new(wallet),
            master,
            client,
            cache_key,
            subscriptions: RefCell::new(HashMap::new()),
            funds_updates: watch::channel(()).0,
            requires_full_scan: requires_full_scan(origin, scanned),
        })))
    }

    pub async fn ensure_same_chain(&self) -> Result<()> {
        ensure_same_chain(&self.0.client, self.network()?).await
    }

    pub async fn initial_scan(&self, enable_apollo: bool, emitter: &impl Emitter) -> Result<()> {
        if self.0.requires_full_scan {
            self.full_scan(enable_apollo, emitter).await
        } else {
            self.resync(enable_apollo, emitter).await
        }
    }
}

fn requires_full_scan(origin: SeedOrigin, scanned: bool) -> bool {
    origin == SeedOrigin::Provided && !scanned
}

fn full_scan_marker_key(key: &str) -> String {
    format!("{key}-full-scan")
}

async fn mark_full_scan(key: &str) -> Result<()> {
    moksha_store::cache::put(&full_scan_marker_key(key), "done")
        .await
        .context("Failed to store the full scan marker")
}

async fn ensure_same_chain(client: &esplora::Client, network: Network) -> Result<()> {
    use bdk_wallet::bitcoin::hashes::Hash;
    use bdk_wallet::bitcoin::BlockHash;

    let served = client
        .genesis_hash()
        .await
        .context("Could not ask the Esplora backends which chain they serve")?;

    let served: BlockHash = served.parse().with_context(|| {
        format!("An Esplora backend answered {served}, which is not a block hash")
    })?;

    let expected = BlockHash::from_byte_array(network.chain_hash().to_bytes());

    if served == expected {
        return Ok(());
    }

    bail!(
        "The configured Esplora backends are not serving {network}. Their genesis block is \
         {served}, and {network}'s is {expected}. Check the URLs in Settings — a \
         {network} wallet pointed at another chain would show an empty balance and \
         build transactions nobody can spend."
    )
}

impl BitcoinWallet {
    pub async fn resync(&self, enable_apollo: bool, emitter: &impl Emitter) -> Result<()> {
        self.sync().await?;
        self.report_balance(enable_apollo, emitter).await?;

        self.persist_staged().await
    }

    pub(crate) async fn report_balance(
        &self,
        enable_apollo: bool,
        emitter: &(impl Emitter + ?Sized),
    ) -> Result<()> {
        let apollo = crate::btc_wallet::lock_fee::apollo_output_shape(
            crate::btc_wallet::lock_fee::apollo_fee(self, enable_apollo).await?,
        );
        let snapshot = self.with_wallet(|wallet| wallet_status_snapshot(wallet, apollo))??;
        let status = self.finish_wallet_status(snapshot).await?;

        emitter.emit(EngineEvent::BitcoinWalletStatus(status));

        Ok(())
    }

    pub async fn full_scan(&self, enable_apollo: bool, emitter: &impl Emitter) -> Result<()> {
        tracing::info!("Scanning the chain via esplora");

        let client = self.client();

        let update = client
            .full_scan(
                || {
                    self.with_wallet(|wallet| {
                        wallet.start_full_scan_at(moksha_time::now_secs()).build()
                    })
                },
                STOP_GAP,
                PARALLEL_REQUESTS,
            )
            .await
            .context("Chain scan failed")?;

        let apollo = crate::btc_wallet::lock_fee::apollo_output_shape(
            crate::btc_wallet::lock_fee::apollo_fee(self, enable_apollo).await?,
        );
        let snapshot = self
            .with_wallet(|wallet| {
                wallet.apply_update(update)?;
                wallet_status_snapshot(wallet, apollo)
            })?
            .context("Failed to apply the chain update")?;
        self.0.funds_updates.send_replace(());

        self.persist_staged().await?;
        mark_full_scan(&self.0.cache_key).await?;

        let status = self.finish_wallet_status(snapshot).await?;

        emitter.emit(EngineEvent::BitcoinWalletStatus(status));

        Ok(())
    }

    async fn finish_wallet_status(
        &self,
        snapshot: WalletStatusSnapshot,
    ) -> Result<BitcoinWalletStatus> {
        let fee_rate = crate::btc_wallet::fee::status_fee_rate(self)
            .await
            .context("Failed to estimate the shared lock output's fee")?;
        let (max_giveable, max_giveable_fee) = crate::btc_wallet::fee::max_giveable_from_snapshot(
            snapshot.dummy_max_giveable,
            snapshot.max_giveable_weight,
            fee_rate,
        )
        .context("Failed to calculate the shared lock output's maximum")?;

        Ok(BitcoinWalletStatus {
            confirmed_sats: snapshot.confirmed_sats,
            pending_sats: snapshot.pending_sats,
            max_giveable_sats: max_giveable.to_sat(),
            max_giveable_fee_sats: max_giveable_fee.to_sat(),
            chain_height: snapshot.chain_height,
            address: snapshot.address,
        })
    }

    pub fn transactions(
        &self,
        swaps: HashMap<String, WalletTransactionSwap>,
    ) -> Result<Vec<WalletTransaction>> {
        self.with_wallet(|wallet| wallet_transactions(wallet, swaps))?
    }

    pub(crate) async fn sync(&self) -> Result<()> {
        let client = self.client();

        let update = client
            .sync(
                || {
                    self.with_wallet(|wallet| {
                        wallet
                            .start_sync_with_revealed_spks_at(moksha_time::now_secs())
                            .build()
                    })
                },
                PARALLEL_REQUESTS,
            )
            .await
            .context("Failed to sync with esplora")?;

        self.with_wallet(|wallet| wallet.apply_update(update))?
            .context("Failed to apply the chain update")?;
        self.0.funds_updates.send_replace(());

        self.persist_staged().await
    }

    pub(crate) async fn persist_staged(&self) -> Result<()> {
        use bdk_wallet::chain::Merge;

        let unsaved = UNSAVED.with(Rc::clone);
        let mut unsaved = unsaved.lock().await;

        let key = &self.0.cache_key;
        let staged = self.borrow_wallet()?.take_staged();
        let changes = unsaved.entry(key.clone()).or_default();
        if let Some(staged) = staged {
            changes.merge(staged);
        }
        if changes.is_empty() {
            unsaved.remove(key);
            return Ok(());
        }
        let changes = changes.clone();

        let mut changeset = cached_changeset(key)
            .await
            .context("Failed to read the stored wallet cache before persisting")?
            .unwrap_or_default();
        changeset.merge(changes);
        let changeset =
            serde_json::to_string(&changeset).context("Failed to serialize the stored wallet")?;
        moksha_store::cache::put(key, &changeset)
            .await
            .context("Failed to store the wallet")?;
        unsaved.remove(key);

        Ok(())
    }
}

struct WalletStatusSnapshot {
    confirmed_sats: u64,
    pending_sats: u64,
    chain_height: u32,
    address: String,
    dummy_max_giveable: Option<Amount>,
    max_giveable_weight: Weight,
}

fn wallet_status_snapshot(
    wallet: &mut Wallet,
    apollo: Option<bitcoin_wallet::ApolloOutputShape>,
) -> Result<WalletStatusSnapshot> {
    let balance = wallet.balance();
    let (dummy_max_giveable, max_giveable_weight) = bitcoin_wallet::dummy_drain(
        wallet,
        TxLock::script_size(),
        Some(MAX_TX_LOCK_INPUTS),
        apollo,
        &crate::btc_wallet::reserved(),
    )
    .context("Failed to calculate the shared lock output's maximum")?;

    Ok(WalletStatusSnapshot {
        confirmed_sats: balance.confirmed.to_sat(),
        pending_sats: (balance.trusted_pending + balance.untrusted_pending).to_sat(),
        chain_height: wallet.latest_checkpoint().height(),
        address: wallet
            .next_unused_address(KeychainKind::External)
            .to_string(),
        dummy_max_giveable,
        max_giveable_weight,
    })
}

fn wallet_transactions(
    wallet: &Wallet,
    mut swaps: HashMap<String, WalletTransactionSwap>,
) -> Result<Vec<WalletTransaction>> {
    let network = wallet.network();
    let mut transactions = wallet
        .transactions()
        .map(|tx| {
            let transaction = &tx.tx_node.tx;
            let txid = tx.tx_node.txid.to_string();
            let (sent, received) = wallet.sent_and_received(transaction);
            let fee_sats = match wallet.calculate_fee(transaction) {
                Ok(fee) => Some(fee.to_sat()),
                Err(CalculateFeeError::MissingTxOut(_)) => None,
                Err(error) => bail!("Failed to calculate the fee of {txid}: {error}"),
            };
            let confirmation = match tx.chain_position {
                ChainPosition::Confirmed { anchor, .. } => {
                    WalletTransactionConfirmation::Confirmed {
                        height: anchor.block_id.height,
                        time: anchor.confirmation_time,
                    }
                }
                ChainPosition::Unconfirmed { last_seen, .. } => {
                    WalletTransactionConfirmation::Unconfirmed { last_seen }
                }
            };
            let spends = sent > Amount::ZERO;
            let address = transaction
                .output
                .iter()
                .filter(|output| wallet.is_mine(output.script_pubkey.clone()) != spends)
                .find_map(|output| Address::from_script(&output.script_pubkey, network).ok())
                .map(|address| address.to_string());

            Ok(WalletTransaction {
                swap: swaps.remove(&txid),
                txid,
                received_sats: received.to_sat(),
                sent_sats: sent.to_sat(),
                fee_sats,
                confirmation,
                address,
            })
        })
        .collect::<Result<Vec<_>>>()?;
    transactions.sort_by(newest_first);

    Ok(transactions)
}

fn newest_first(left: &WalletTransaction, right: &WalletTransaction) -> Ordering {
    use WalletTransactionConfirmation::{Confirmed, Unconfirmed};

    let order = match (&left.confirmation, &right.confirmation) {
        (Unconfirmed { last_seen: left }, Unconfirmed { last_seen: right }) => right.cmp(left),
        (Unconfirmed { .. }, Confirmed { .. }) => Ordering::Less,
        (Confirmed { .. }, Unconfirmed { .. }) => Ordering::Greater,
        (Confirmed { height: left, .. }, Confirmed { height: right, .. }) => right.cmp(left),
    };
    order.then_with(|| left.txid.cmp(&right.txid))
}

pub fn insufficient_funds(error: &anyhow::Error) -> Option<InsufficientFunds> {
    error
        .chain()
        .find_map(|cause| match cause.downcast_ref::<CreateTxError>()? {
            CreateTxError::CoinSelection(funds) => Some(funds.clone()),
            _ => None,
        })
}

fn inputs_spendable(
    wallet: &Wallet,
    reserved: &HashSet<OutPoint>,
    transaction: &bdk_wallet::bitcoin::Psbt,
) -> bool {
    transaction.unsigned_tx.input.iter().all(|input| {
        wallet.get_utxo(input.previous_output).is_some()
            && !reserved.contains(&input.previous_output)
    })
}

async fn wallet_changeset(key: &str) -> Result<Option<ChangeSet>> {
    use bdk_wallet::chain::Merge;

    let unsaved = UNSAVED.with(Rc::clone);
    let unsaved = unsaved.lock().await;

    let stored = cached_changeset(key)
        .await
        .context("Failed to read the stored wallet cache")?;
    let Some(changes) = unsaved.get(key) else {
        return Ok(stored);
    };
    let mut changeset = stored.unwrap_or_default();
    changeset.merge(changes.clone());

    Ok(Some(changeset))
}

async fn cached_changeset(key: &str) -> Result<Option<ChangeSet>> {
    moksha_store::cache::get(key)
        .await?
        .map(|changeset| deserialize_changeset(&changeset))
        .transpose()
}

fn deserialize_changeset(changeset: &str) -> Result<ChangeSet> {
    serde_json::from_str(changeset).context("Failed to deserialize the stored wallet")
}

#[cfg(test)]
mod transaction_tests;

#[cfg(test)]
mod cache_tests;

#[cfg(test)]
mod persist_tests;

#[cfg(test)]
mod spendable_tests;
