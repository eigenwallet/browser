use crate::channel::{BitcoinWalletStatus, Emitter, EngineEvent, SyncServerUrls, WalletReady};
use crate::esplora;
use crate::storage;
use anyhow::{bail, Context, Result};
use bdk_wallet::bitcoin::bip32::Xpriv;
use bdk_wallet::bitcoin::{Amount, Network, Weight};
use bdk_wallet::template::Bip84;
use bdk_wallet::{ChangeSet, KeychainKind, Wallet};
use bip39::Mnemonic;
use libp2p::identity;
use std::cell::RefCell;
use std::rc::Rc;
use swap_core::bitcoin::TxLock;

const STOP_GAP: usize = 20;

const PARALLEL_REQUESTS: usize = 5;

thread_local! {
    static WALLET: RefCell<Option<WalletState>> = const { RefCell::new(None) };

    static PERSIST_LOCK: Rc<futures::lock::Mutex<()>> =
        Rc::new(futures::lock::Mutex::new(()));
}

struct WalletState {
    wallet: Wallet,
    client: esplora::Client,
    key: String,
    identity: identity::Keypair,
    fingerprint: String,
    monero_double_spend_safe_confirmations: u64,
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

    let sync_identity = identity.clone();
    WALLET.with(|slot| {
        slot.borrow_mut().replace(WalletState {
            wallet,
            client: client.clone(),
            key,
            identity,
            fingerprint: fingerprint.clone(),
            monero_double_spend_safe_confirmations,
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

    emitter.emit(EngineEvent::WalletReady(WalletReady {
        fingerprint,
        mnemonic: mnemonic.to_string(),
        address: address.to_string(),
        network: network.to_string(),
        peer_id,
    }));

    drop(replacement);

    ensure_same_chain(&client, network).await?;

    if requires_full_scan(newly_generated, scanned) {
        return full_scan(emitter).await;
    }

    resync(emitter).await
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
    let snapshot = with_wallet(wallet_status_snapshot)??;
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

    let snapshot = with_wallet(|wallet| {
        wallet.apply_update(update)?;
        wallet_status_snapshot(wallet)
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

fn wallet_status_snapshot(wallet: &mut Wallet) -> Result<WalletStatusSnapshot> {
    let balance = wallet.balance();
    let (dummy_max_giveable, max_giveable_weight) =
        bitcoin_wallet::dummy_drain(wallet, TxLock::script_size())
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
