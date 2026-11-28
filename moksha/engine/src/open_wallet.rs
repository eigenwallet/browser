use crate::swap::{EngineSession, MakerSubscription};
use anyhow::{Context, Result};
use bip39::Mnemonic;
use bitcoin::Network;
use libp2p::identity;
use moksha_bitcoin_wallet::BitcoinWallet;
use moksha_protocol::{
    Emitter, EngineEvent, SyncServerUrls, SyncSummary, WalletReady, WalletTransaction,
};
use moksha_store::document::Document;
use moksha_sync::WalletSync;
use std::cell::RefCell;
use std::rc::Rc;
use std::sync::Arc;
use swap_bob::apollo::{ApolloEncryptionKey, ApolloKeys};
use swap_machine::bob::SwapSecretKeys;

pub(crate) const NO_WALLET: &str = "No wallet yet — create or restore one first";

pub(crate) struct OpenWallet {
    pub(crate) bitcoin: BitcoinWallet,
    identity: identity::Keypair,
    pub(crate) fingerprint: String,
    monero_double_spend_safe_confirmations: u64,
    enable_apollo: bool,
    apollo_keys: EngineApolloKeys,
    pub(crate) document: Document,
    pub(crate) sync: WalletSync,
    pub(crate) session: RefCell<Option<EngineSession>>,
    pub(crate) maker: RefCell<Option<MakerSubscription>>,
}

thread_local! {
    static OPEN_WALLET: RefCell<Option<Rc<OpenWallet>>> = const { RefCell::new(None) };
}

impl OpenWallet {
    pub(crate) fn if_still_open<R>(self: &Rc<Self>, f: impl FnOnce(&Self) -> R) -> Result<R> {
        let open = open()?;
        anyhow::ensure!(
            Rc::ptr_eq(&open, self),
            "The wallet was replaced while this was built for the previous one"
        );

        Ok(f(&open))
    }

    pub(crate) async fn shut_down(&self) -> Result<()> {
        drop(self.session.borrow_mut().take());
        drop(self.maker.borrow_mut().take());

        self.sync.stop().await
    }
}

pub(crate) fn open() -> Result<Rc<OpenWallet>> {
    OPEN_WALLET.with(|slot| {
        slot.try_borrow()
            .context("The open wallet is already borrowed")?
            .clone()
            .context(NO_WALLET)
    })
}

pub(crate) fn with_open<R>(f: impl FnOnce(&OpenWallet) -> R) -> Result<R> {
    let open = open()?;

    Ok(f(&open))
}

pub(crate) fn is_open() -> Result<bool> {
    OPEN_WALLET.with(|slot| {
        Ok(slot
            .try_borrow()
            .context("The open wallet is already borrowed")?
            .is_some())
    })
}

pub(crate) fn install(wallet: OpenWallet) -> Result<Option<Rc<OpenWallet>>> {
    OPEN_WALLET.with(|slot| {
        Ok(slot
            .try_borrow_mut()
            .context("The open wallet is already borrowed")?
            .replace(Rc::new(wallet)))
    })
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
    use bitcoin::hashes::{sha256, Hash, HashEngine};

    let mut engine = sha256::Hash::engine();
    engine.input(domain);
    engine.input(seed);

    sha256::Hash::from_engine(engine).to_byte_array()
}

pub(crate) fn ensure_not_initialized() -> Result<()> {
    anyhow::ensure!(
        !is_open()?,
        "Backups can only be restored before opening a wallet"
    );
    Ok(())
}

pub(crate) fn network() -> Result<Network> {
    with_open(|open| open.bitcoin.network())?
}

pub(crate) fn monero_double_spend_safe_confirmations() -> Result<u64> {
    with_open(|open| open.monero_double_spend_safe_confirmations)
}

pub(crate) fn apollo_enabled() -> Result<bool> {
    with_open(|open| open.enable_apollo)
}

pub(crate) fn apollo_keys() -> Result<EngineApolloKeys> {
    with_open(|open| open.apollo_keys.clone())
}

pub(crate) fn bitcoin() -> Result<BitcoinWallet> {
    with_open(|open| open.bitcoin.clone())
}

pub(crate) fn identity() -> Result<identity::Keypair> {
    with_open(|open| open.identity.clone())
}

pub(crate) async fn sync_summary() -> Result<SyncSummary> {
    match with_open(|open| open.sync.clone())? {
        WalletSync::NotConfigured => Ok(SyncSummary::NotConfigured),
        WalletSync::Running(active) => active.summary().await,
    }
}

pub(crate) async fn seed_phrase() -> Result<String> {
    let open = open()?;
    let network = open.bitcoin.network()?;
    let fingerprint = open.fingerprint.clone();

    let mnemonic = crate::seeds::open(network, &fingerprint).await?;

    open.if_still_open(|_| ())
        .context("The active wallet changed while its seed phrase was being read")?;

    Ok(mnemonic.to_string())
}

pub(crate) fn fingerprint(mnemonic: &Mnemonic) -> String {
    use bitcoin::hashes::{sha256, Hash};

    let digest = sha256::Hash::hash(mnemonic.to_string().as_bytes());

    digest.to_string()[..16].to_owned()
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
            let entropy: [u8; 16] = crate::seeds::rand_entropy()?;
            Mnemonic::from_entropy(&entropy).context("Failed to generate a mnemonic")?
        }
    };

    let seed = mnemonic.to_seed("");
    let identity = moksha_p2p::network_identity(&seed)?;
    let apollo_keys = EngineApolloKeys::derive(&seed);

    let fingerprint = fingerprint(&mnemonic);
    let cache_key = crate::storage::bitcoin_cache_key(network, &fingerprint)?;
    let bitcoin =
        BitcoinWallet::open(&seed, cache_key, network, esplora_urls, newly_generated).await?;

    let address = bitcoin.first_address()?;
    let peer_id = identity.public().to_peer_id().to_string();

    let actor = crate::seeds::actor_id().await?;
    let document = crate::storage::open_wallet_document(network, &fingerprint, actor).await?;

    let (previous_stopped, start_sync) = futures::channel::oneshot::channel();
    let sync = moksha_sync::build_wallet(
        &seed,
        identity.clone(),
        sync_servers,
        network,
        document.clone(),
        emitter.clone(),
        start_sync,
    )?;

    let previous = install(OpenWallet {
        bitcoin: bitcoin.clone(),
        identity,
        fingerprint: fingerprint.clone(),
        monero_double_spend_safe_confirmations,
        enable_apollo,
        apollo_keys,
        document,
        sync,
        session: RefCell::new(None),
        maker: RefCell::new(None),
    })?;

    crate::swap::forget_quotes();
    crate::apollo::stop();

    if let Some(previous) = previous {
        previous
            .shut_down()
            .await
            .context("Failed to stop the previous wallet")?;
    }

    let _ = previous_stopped.send(());

    let env_config = crate::swap::env_config()?;
    let apollo_wallet = moksha_bitcoin_wallet::handle(
        bitcoin.clone(),
        enable_apollo,
        &env_config,
        emitter.clone(),
    )?;
    let apollo_db = Arc::new(
        crate::storage::swap_database().context("Failed to open the swap database for Apollo")?,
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

    bitcoin.ensure_same_chain().await?;

    let scan = bitcoin.initial_scan(enable_apollo, emitter).await;

    crate::apollo::start_recovery(apollo_wallet, apollo_db, emitter.clone());

    scan
}

pub(crate) fn transactions() -> Result<Vec<WalletTransaction>> {
    let swaps = crate::storage::swap_database()
        .context("Failed to open the swap database for the wallet transactions")
        .and_then(|database| database.swaps_by_bitcoin_txid())
        .context("Failed to match the wallet transactions to swaps")?;

    bitcoin()?.transactions(swaps)
}
