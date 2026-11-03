use crate::channel::{
    BitcoinWalletStatus, Emitter, EngineEvent, SyncServerUrls, WalletReady, WalletTransaction,
    WalletTransactionConfirmation, WalletTransactionSwap,
};
use crate::esplora;
use crate::storage;
use anyhow::{bail, Context, Result};
use bdk_wallet::bitcoin::bip32::Xpriv;
use bdk_wallet::bitcoin::{Address, Amount, Network, Weight};
use bdk_wallet::chain::tx_graph::CalculateFeeError;
use bdk_wallet::chain::ChainPosition;
use bdk_wallet::template::Bip84;
use bdk_wallet::{ChangeSet, KeychainKind, Wallet};
use bip39::Mnemonic;
use libp2p::identity;
use std::cell::RefCell;
use std::cmp::Ordering;
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::Arc;
use swap_bob::apollo::{ApolloEncryptionKey, ApolloKeys};
use swap_core::bitcoin::{TxLock, MAX_TX_LOCK_INPUTS};
use swap_machine::bob::SwapSecretKeys;

const STOP_GAP: usize = 20;

const PARALLEL_REQUESTS: usize = 5;

thread_local! {
    static WALLET: RefCell<Option<WalletState>> = const { RefCell::new(None) };

    static PERSIST_LOCK: Rc<futures::lock::Mutex<()>> =
        Rc::new(futures::lock::Mutex::new(()));
}

struct WalletState {
    wallet: Wallet,
    master: Xpriv,
    client: esplora::Client,
    key: String,
    identity: identity::Keypair,
    fingerprint: String,
    monero_double_spend_safe_confirmations: u64,
    enable_apollo: bool,
    apollo_keys: EngineApolloKeys,
}

const APOLLO_ENCRYPTION_KEY_DOMAIN: &[u8] = b"eigenwallet/moksha-engine/apollo-encryption-key/v1";
const SWAP_SECRET_KEYS_DOMAIN: &[u8] = b"eigenwallet/moksha-engine/bob-swap-secret-keys/v1";

#[derive(Clone)]
pub(crate) struct EngineApolloKeys {
    encryption_key: ApolloEncryptionKey,
    secret_keys_root: [u8; 32],
}

impl EngineApolloKeys {
    fn derive(seed: &[u8; 64]) -> Self {
        Self {
            encryption_key: ApolloEncryptionKey::new(domain_hash(
                APOLLO_ENCRYPTION_KEY_DOMAIN,
                seed,
            )),
            secret_keys_root: domain_hash(SWAP_SECRET_KEYS_DOMAIN, seed),
        }
    }
}

impl ApolloKeys for EngineApolloKeys {
    fn apollo_encryption_key(&self) -> ApolloEncryptionKey {
        self.encryption_key.clone()
    }

    fn swap_secret_keys(&self, swap_id: uuid::Uuid) -> SwapSecretKeys {
        SwapSecretKeys::derive(self.secret_keys_root, swap_id)
    }
}

fn domain_hash(domain: &[u8], seed: &[u8; 64]) -> [u8; 32] {
    use bdk_wallet::bitcoin::hashes::{sha256, Hash, HashEngine};

    let mut engine = sha256::Hash::engine();
    engine.input(domain);
    engine.input(seed);

    sha256::Hash::from_engine(engine).to_byte_array()
}

const NO_WALLET: &str = "No wallet yet — create or restore one first";

pub(crate) fn ensure_not_initialized() -> Result<()> {
    anyhow::ensure!(
        WALLET.with(|slot| slot.borrow().is_none()),
        "Backups can only be restored before opening a wallet"
    );
    Ok(())
}

pub(crate) fn with_wallet<R>(f: impl FnOnce(&mut Wallet) -> R) -> Result<R> {
    WALLET.with(|slot| {
        let mut slot = slot.borrow_mut();
        let Some(state) = slot.as_mut() else {
            bail!(NO_WALLET);
        };

        Ok(f(&mut state.wallet))
    })
}

pub(crate) fn prove_utxo_ownership(
    psbt: &bdk_wallet::bitcoin::Psbt,
    challenge: utxo_ownership_proof::Challenge,
) -> Result<Vec<utxo_ownership_proof::OwnershipProof>> {
    WALLET.with(|slot| {
        let slot = slot.borrow();
        let Some(state) = slot.as_ref() else {
            bail!(NO_WALLET);
        };

        bitcoin_wallet::prove_utxo_ownership(&state.master, psbt, challenge)
    })
}

pub(crate) fn client() -> Result<esplora::Client> {
    WALLET.with(|slot| {
        let slot = slot.borrow();
        let Some(state) = slot.as_ref() else {
            bail!(NO_WALLET);
        };

        Ok(state.client.clone())
    })
}

pub(crate) fn now_secs() -> u64 {
    (js_sys::Date::now() / 1000.0) as u64
}

pub(crate) fn now_micros() -> i64 {
    (js_sys::Date::now() * 1_000.0) as i64
}

const NETWORK_IDENTITY_DOMAIN: &[u8] = b"eigenwallet/moksha-engine/libp2p-identity/v1";

fn network_identity(seed: &[u8; 64]) -> Result<identity::Keypair> {
    use bdk_wallet::bitcoin::hashes::{sha256, Hash, HashEngine};

    let mut engine = sha256::Hash::engine();
    engine.input(NETWORK_IDENTITY_DOMAIN);
    engine.input(seed);

    let mut key = sha256::Hash::from_engine(engine).to_byte_array();

    identity::Keypair::ed25519_from_bytes(&mut key)
        .context("Failed to derive the network identity from the wallet seed")
}

pub(crate) fn network() -> Result<Network> {
    WALLET.with(|slot| {
        let slot = slot.borrow();

        slot.as_ref()
            .map(|state| state.wallet.network())
            .context(NO_WALLET)
    })
}

pub(crate) fn monero_double_spend_safe_confirmations() -> Result<u64> {
    WALLET.with(|slot| {
        let slot = slot.borrow();

        slot.as_ref()
            .map(|state| state.monero_double_spend_safe_confirmations)
            .context(NO_WALLET)
    })
}

pub(crate) fn apollo_enabled() -> Result<bool> {
    WALLET.with(|slot| {
        let slot = slot.borrow();

        slot.as_ref()
            .map(|state| state.enable_apollo)
            .context(NO_WALLET)
    })
}

pub(crate) fn apollo_keys() -> Result<EngineApolloKeys> {
    WALLET.with(|slot| {
        let slot = slot.borrow();

        slot.as_ref()
            .map(|state| state.apollo_keys.clone())
            .context(NO_WALLET)
    })
}

pub(crate) fn identity() -> Result<identity::Keypair> {
    WALLET.with(|slot| {
        let slot = slot.borrow();
        let Some(state) = slot.as_ref() else {
            bail!(NO_WALLET);
        };

        Ok(state.identity.clone())
    })
}

pub(crate) async fn seed_phrase() -> Result<String> {
    let (network, fingerprint) = WALLET.with(|slot| {
        let slot = slot.borrow();
        let Some(state) = slot.as_ref() else {
            bail!(NO_WALLET);
        };

        Ok((state.wallet.network(), state.fingerprint.clone()))
    })?;
    let mnemonic = crate::seeds::open(network, &fingerprint).await?;

    let still_active = WALLET.with(|slot| {
        slot.borrow().as_ref().is_some_and(|state| {
            state.wallet.network() == network && state.fingerprint == fingerprint
        })
    });
    anyhow::ensure!(
        still_active,
        "The active wallet changed while its seed phrase was being read"
    );

    Ok(mnemonic.to_string())
}

pub(crate) fn fingerprint(mnemonic: &Mnemonic) -> String {
    use bdk_wallet::bitcoin::hashes::{sha256, Hash};

    let digest = sha256::Hash::hash(mnemonic.to_string().as_bytes());

    digest.to_string()[..16].to_owned()
}

fn wallet_key(mnemonic: &Mnemonic, network: Network) -> Result<String> {
    Ok(format!(
        "bdk-{}-{}",
        storage::network_name(network)?,
        fingerprint(mnemonic)
    ))
}

pub async fn init<E>(
    mnemonic: Option<String>,
    newly_generated: bool,
    esplora_urls: impl IntoIterator<Item = String>,
    sync_servers: SyncServerUrls,
    network: Network,
    monero_double_spend_safe_confirmations: u64,
    enable_apollo: bool,
    replacement: crate::swap_drivers::WalletReplacementGuard,
    emitter: &E,
) -> Result<()>
where
    E: Emitter + Clone + 'static,
{
    let mnemonic = match mnemonic {
        Some(words) => words
            .trim()
            .parse::<Mnemonic>()
            .context("Not a valid BIP39 mnemonic")?,
        None => {
            let entropy: [u8; 16] = rand_entropy()?;
            Mnemonic::from_entropy(&entropy).context("Failed to generate a mnemonic")?
        }
    };

    let seed = mnemonic.to_seed("");
    let master = Xpriv::new_master(network, &seed).context("Failed to derive the master key")?;
    let identity = network_identity(&seed)?;
    let apollo_keys = EngineApolloKeys::derive(&seed);

    let fingerprint = fingerprint(&mnemonic);
    let key = wallet_key(&mnemonic, network)?;
    let stored = cached_changeset(&key)
        .await
        .context("Failed to read the stored wallet cache")?;

    let seen_before = stored.is_some();
    let scanned = seen_before
        && crate::cache::get(&full_scan_marker_key(&key))
            .await
            .context("Failed to read the full scan marker")?
            .is_some();
    if newly_generated {
        mark_full_scan(&key).await?;
    }

    let wallet = match stored {
        Some(changeset) => {
            tracing::info!(target: "moksha_engine", "Found stored chain data for this wallet, skipping a full rescan");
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

    let client = esplora::connect(esplora_urls).context("Failed to create the Esplora balancer")?;

    let address = wallet.peek_address(KeychainKind::External, 0);
    let peer_id = identity.public().to_peer_id().to_string();

    crate::swap::forget_session();
    crate::sync::stop_wallet()
        .await
        .context("Failed to stop synchronization for the previous wallet")?;

    let actor = crate::seeds::actor_id().await?;
    let document = storage::open_wallet(network, &fingerprint, actor).await?;

    crate::apollo::stop();

    let sync_identity = identity.clone();
    WALLET.with(|slot| {
        slot.borrow_mut().replace(WalletState {
            wallet,
            master,
            client: client.clone(),
            key,
            identity,
            fingerprint: fingerprint.clone(),
            monero_double_spend_safe_confirmations,
            enable_apollo,
            apollo_keys,
        })
    });
    crate::sync::start_wallet(
        &seed,
        sync_identity,
        sync_servers,
        network,
        document,
        emitter.clone(),
    )
    .await?;

    let env_config = crate::swap::env_config()?;
    let apollo_wallet = crate::btc_wallet::handle(&env_config, emitter.clone())?;
    let apollo_db = Arc::new(
        crate::database::AutomergeDatabase::open()
            .await
            .context("Failed to open the swap database for Apollo")?,
    );
    crate::apollo::start_publisher(apollo_wallet.clone(), apollo_db.clone(), emitter.clone())
        .await?;

    emitter.emit(EngineEvent::WalletReady(WalletReady {
        fingerprint,
        mnemonic: mnemonic.to_string(),
        address: address.to_string(),
        network: network.to_string(),
        peer_id,
    }));

    drop(replacement);

    ensure_same_chain(&client, network).await?;

    let scan = if requires_full_scan(newly_generated, scanned) {
        full_scan(emitter).await
    } else {
        resync(emitter).await
    };

    crate::apollo::start_recovery(apollo_wallet, apollo_db, emitter.clone());

    scan
}

fn requires_full_scan(newly_generated: bool, scanned: bool) -> bool {
    !newly_generated && !scanned
}

fn full_scan_marker_key(key: &str) -> String {
    format!("{key}-full-scan")
}

async fn mark_full_scan(key: &str) -> Result<()> {
    crate::cache::put(&full_scan_marker_key(key), "done")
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

pub async fn resync(emitter: &impl Emitter) -> Result<()> {
    tracing::info!(target: "moksha_engine", "Syncing known addresses via esplora");

    sync().await?;
    report_balance(emitter).await?;

    persist_staged().await
}

pub async fn report_balance(emitter: &(impl Emitter + ?Sized)) -> Result<()> {
    let apollo = crate::btc_wallet::apollo_output_shape(crate::btc_wallet::apollo_fee().await?);
    let snapshot = with_wallet(|wallet| wallet_status_snapshot(wallet, apollo))??;
    let status = finish_wallet_status(snapshot).await?;

    emitter.emit(EngineEvent::BitcoinWalletStatus(status));

    Ok(())
}

pub async fn full_scan(emitter: &impl Emitter) -> Result<()> {
    tracing::info!(target: "moksha_engine", "Scanning the chain via esplora");

    let client = client()?;

    let update = client
        .full_scan(
            || {
                with_wallet(|wallet| wallet.start_full_scan_at(now_secs()).build())
            },
            STOP_GAP,
            PARALLEL_REQUESTS,
        )
        .await
        .context("Chain scan failed")?;

    let apollo = crate::btc_wallet::apollo_output_shape(crate::btc_wallet::apollo_fee().await?);
    let snapshot = with_wallet(|wallet| {
        wallet.apply_update(update)?;
        wallet_status_snapshot(wallet, apollo)
    })?
    .context("Failed to apply the chain update")?;

    persist_staged().await?;
    mark_full_scan(&wallet_store_key()?).await?;

    let status = finish_wallet_status(snapshot).await?;

    emitter.emit(EngineEvent::BitcoinWalletStatus(status));

    Ok(())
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

async fn finish_wallet_status(snapshot: WalletStatusSnapshot) -> Result<BitcoinWalletStatus> {
    let fee_rate = crate::btc_wallet::status_fee_rate()
        .await
        .context("Failed to estimate the shared lock output's fee")?;
    let (max_giveable, max_giveable_fee) = crate::btc_wallet::max_giveable_from_snapshot(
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

pub(crate) async fn transactions() -> Result<Vec<WalletTransaction>> {
    let swaps = crate::database::swaps_by_bitcoin_txid()
        .await
        .context("Failed to match the wallet transactions to swaps")?;

    with_wallet(|wallet| wallet_transactions(wallet, swaps))?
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

pub(crate) async fn sync() -> Result<()> {
    let client = client()?;

    let update = client
        .sync(
            || with_wallet(|wallet| wallet.start_sync_with_revealed_spks_at(now_secs()).build()),
            PARALLEL_REQUESTS,
        )
        .await
        .context("Failed to sync with esplora")?;

    with_wallet(|wallet| wallet.apply_update(update))?
        .context("Failed to apply the chain update")?;

    persist_staged().await
}

pub(crate) async fn persist_staged() -> Result<()> {
    use bdk_wallet::chain::Merge;

    let lock = PERSIST_LOCK.with(|lock| lock.clone());
    let _guard = lock.lock().await;

    let key = wallet_store_key()?;
    let stored = cached_changeset(&key)
        .await
        .context("Failed to read the stored wallet cache before persisting")?;
    let Some(staged) = with_wallet(|wallet| wallet.take_staged())? else {
        return Ok(());
    };

    let mut changeset = if let Some(changeset) = stored {
        changeset
    } else {
        ChangeSet::default()
    };
    changeset.merge(staged);
    let changeset =
        serde_json::to_string(&changeset).context("Failed to serialize the stored wallet")?;
    crate::cache::put(&key, &changeset)
        .await
        .context("Failed to store the wallet")?;

    Ok(())
}

async fn cached_changeset(key: &str) -> Result<Option<ChangeSet>> {
    crate::cache::get(key)
        .await?
        .map(|changeset| deserialize_changeset(&changeset))
        .transpose()
}

fn deserialize_changeset(changeset: &str) -> Result<ChangeSet> {
    serde_json::from_str(changeset).context("Failed to deserialize the stored wallet")
}

fn wallet_store_key() -> Result<String> {
    WALLET.with(|slot| {
        let slot = slot.borrow();
        let Some(state) = slot.as_ref() else {
            bail!(NO_WALLET);
        };

        Ok(state.key.clone())
    })
}

#[cfg(test)]
pub(crate) async fn remove_current_cache_entry() -> Result<()> {
    crate::cache::remove(&wallet_store_key()?).await
}

pub(crate) fn rand_entropy<const N: usize>() -> Result<[u8; N]> {
    let mut bytes = [0u8; N];
    getrandom::fill(&mut bytes).context("No entropy available")?;
    Ok(bytes)
}

#[cfg(test)]
mod transaction_tests {
    use super::*;
    use crate::channel::SwapTransactionKind;
    use bdk_wallet::bitcoin::hashes::Hash;
    use bdk_wallet::bitcoin::{
        absolute, transaction, BlockHash, OutPoint, ScriptBuf, Sequence, Transaction, TxIn, TxOut,
        Txid, WScriptHash, Witness,
    };
    use bdk_wallet::chain::{BlockId, ConfirmationBlockTime, TxUpdate};
    use bdk_wallet::Update;
    use std::sync::Arc;

    fn transaction(inputs: Vec<OutPoint>, output: Vec<TxOut>) -> Transaction {
        Transaction {
            version: transaction::Version::TWO,
            lock_time: absolute::LockTime::ZERO,
            input: inputs
                .into_iter()
                .map(|previous_output| TxIn {
                    previous_output,
                    script_sig: ScriptBuf::new(),
                    sequence: Sequence::MAX,
                    witness: Witness::new(),
                })
                .collect(),
            output,
        }
    }

    fn output(sats: u64, script_pubkey: ScriptBuf) -> TxOut {
        TxOut {
            value: Amount::from_sat(sats),
            script_pubkey,
        }
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn transactions_have_a_direction_a_fee_and_their_swap() {
        let master = Xpriv::new_master(Network::Regtest, &[7; 64]).expect("master key");
        let mut wallet = Wallet::create(
            Bip84(master, KeychainKind::External),
            Bip84(master, KeychainKind::Internal),
        )
        .network(Network::Regtest)
        .create_wallet_no_persist()
        .expect("create the wallet");
        let deposit_address = wallet.reveal_next_address(KeychainKind::External).address;
        let change_address = wallet.reveal_next_address(KeychainKind::Internal).address;
        let lock_script = ScriptBuf::new_p2wsh(&WScriptHash::from_byte_array([2; 32]));

        let deposit = transaction(
            vec![OutPoint::new(Txid::from_byte_array([1; 32]), 0)],
            vec![output(100_000, deposit_address.script_pubkey())],
        );
        let lock = transaction(
            vec![OutPoint::new(deposit.compute_txid(), 0)],
            vec![
                output(60_000, lock_script.clone()),
                output(39_000, change_address.script_pubkey()),
            ],
        );
        let block = BlockId {
            height: 1,
            hash: BlockHash::from_byte_array([3; 32]),
        };
        wallet
            .apply_update(Update {
                chain: Some(wallet.latest_checkpoint().insert(block)),
                ..Default::default()
            })
            .expect("add the block");
        let mut tx_update = TxUpdate::default();
        tx_update.txs = vec![Arc::new(deposit.clone()), Arc::new(lock.clone())];
        tx_update.anchors = [(
            ConfirmationBlockTime {
                block_id: block,
                confirmation_time: 1_700_000_000,
            },
            deposit.compute_txid(),
        )]
        .into();
        tx_update.seen_ats = [(lock.compute_txid(), 1_700_000_600)].into();
        wallet
            .apply_update(Update {
                tx_update,
                ..Default::default()
            })
            .expect("add the transactions");

        let swap = WalletTransactionSwap {
            swap_id: "6c03d324-9666-4747-b8da-5aaea21c6df7".to_owned(),
            kind: SwapTransactionKind::BitcoinLock,
            btc_amount: 60_000,
            xmr_amount: 84,
            state_name: "btc is locked".to_owned(),
            finished_at_micros: None,
            transactions: Vec::new(),
        };
        let swaps = HashMap::from([(lock.compute_txid().to_string(), swap.clone())]);

        assert_eq!(
            wallet_transactions(&wallet, swaps).expect("list the transactions"),
            vec![
                WalletTransaction {
                    txid: lock.compute_txid().to_string(),
                    received_sats: 39_000,
                    sent_sats: 100_000,
                    fee_sats: Some(1_000),
                    confirmation: WalletTransactionConfirmation::Unconfirmed {
                        last_seen: Some(1_700_000_600),
                    },
                    address: Some(
                        Address::from_script(&lock_script, Network::Regtest)
                            .expect("the lock script has an address")
                            .to_string()
                    ),
                    swap: Some(swap),
                },
                WalletTransaction {
                    txid: deposit.compute_txid().to_string(),
                    received_sats: 100_000,
                    sent_sats: 0,
                    fee_sats: None,
                    confirmation: WalletTransactionConfirmation::Confirmed {
                        height: 1,
                        time: 1_700_000_000,
                    },
                    address: Some(deposit_address.to_string()),
                    swap: None,
                },
            ]
        );
    }
}

#[cfg(test)]
mod cache_key_tests {
    use super::*;

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn the_same_seed_has_separate_network_caches() {
        let mnemonic: Mnemonic =
            "start muffin output title parent broccoli below zero juice parent square rhythm"
                .parse()
                .expect("valid mnemonic");
        assert_ne!(
            wallet_key(&mnemonic, Network::Bitcoin).expect("mainnet key"),
            wallet_key(&mnemonic, Network::Testnet).expect("testnet key")
        );
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn scan_kind_matches_wallet_origin_and_cache() {
        assert!(!requires_full_scan(true, false));
        assert!(!requires_full_scan(true, true));
        assert!(requires_full_scan(false, false));
        assert!(!requires_full_scan(false, true));
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn an_invalid_wallet_cache_is_an_error_not_an_empty_wallet() {
        let error = deserialize_changeset("not json").expect_err("reject invalid cache");

        assert!(format!("{error:#}").contains("Failed to deserialize the stored wallet"));
    }
}
