use crate::open_wallet::WalletSettings;
use anyhow::{bail, Context, Result};
use bip39::Mnemonic;
use bitcoin::Network;
use futures::channel::{mpsc, oneshot};
use futures::StreamExt;
use moksha_bitcoin_wallet::SeedOrigin;
use moksha_protocol::{Emitter, EngineEvent, MakerMultiaddr, MoneroNodeUrl, SyncServerUrls};
use serde::{Deserialize, Serialize};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::sync::Arc;
use swap_env::env;
use swap_machine::bob::BobState;
use swap_machine::common::{Database, State};
use swap_p2p::protocols::cooperative_xmr_redeem_after_punish::CooperativeXmrRedeemRejectReason;
use uuid::Uuid;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use wasm_bindgen_test::wasm_bindgen_test;

const HARNESS_URL: &str = "ws://127.0.0.1:57345";

thread_local! {
    static HARNESS_ENV: Cell<Option<env::Config>> = const { Cell::new(None) };

    static ENVIRONMENT: RefCell<Option<Environment>> = const { RefCell::new(None) };

    static SWAPS: RefCell<HashMap<Uuid, swap_bob::Swap>> = RefCell::new(HashMap::new());

    static RECOVERED: RefCell<Vec<Uuid>> = const { RefCell::new(Vec::new()) };
}

pub(super) fn harness_env_config() -> Option<env::Config> {
    HARNESS_ENV.get()
}

#[derive(Clone)]
struct Environment {
    maker: MakerMultiaddr,
    monero_node: MoneroNodeUrl,
}

#[derive(Debug, Deserialize)]
struct Request {
    id: u64,
    call: Call,
}

#[derive(Debug, Deserialize)]
enum Call {
    Setup {
        esplora_url: String,
        monero_node: MoneroNodeUrl,
        maker: MakerMultiaddr,
        env_config: Box<env::Config>,
        mnemonic: Option<String>,
    },
    Sync,
    Balance,
    TransactionFee {
        txid: bitcoin::Txid,
    },
    SpendingTransactions,
    WaitUntilConfirmed {
        txid: bitcoin::Txid,
        script: bitcoin::ScriptBuf,
        confirmations: u32,
    },
    Start {
        swap_id: Uuid,
        btc_sats: u64,
        monero_receive_address: String,
    },
    Step {
        swap_id: Uuid,
    },
    Resume {
        swap_id: Uuid,
    },
    AbortSwapSetup {
        swap_id: Uuid,
    },
    Disconnect,
    RecoveredSwaps,
    State {
        swap_id: Uuid,
    },
    PeerId {
        swap_id: Uuid,
    },
    Addresses {
        peer_id: String,
    },
    MoneroAddressPool {
        swap_id: Uuid,
    },
    ApolloProgress {
        swap_id: Uuid,
    },
}

#[derive(Serialize)]
struct Ready {
    address: String,
    mnemonic: String,
}

#[derive(Serialize)]
struct Response {
    id: u64,
    result: Result<serde_json::Value, EngineError>,
}

#[derive(Serialize)]
struct EngineError {
    message: String,
    cooperative_xmr_redeem_rejection: Option<CooperativeXmrRedeemRejectReason>,
}

impl From<anyhow::Error> for EngineError {
    fn from(error: anyhow::Error) -> Self {
        EngineError {
            message: format!("{error:#}"),
            cooperative_xmr_redeem_rejection: error
                .chain()
                .find_map(|cause| cause.downcast_ref::<CooperativeXmrRedeemRejectReason>())
                .cloned(),
        }
    }
}

#[wasm_bindgen_test]
#[ignore = "requires the swap docker harness; run by SWAP_TEST_TAKER=moksha"]
async fn remote_bob() {
    moksha_test_storage::install();
    console_error_panic_hook::set_once();
    crate::tracing_bridge::install(RemoteEmitter).expect("the log bridge should install");

    let (socket, mut requests) = open(HARNESS_URL)
        .await
        .expect("the harness should accept the connection");

    while let Some(text) = requests.next().await {
        let request: Request =
            serde_json::from_str(&text).expect("the harness should send a valid request");

        if let Call::Disconnect = request.call {
            tracing::info!(target: "moksha_engine", "The harness stops the event loop");
            let stopped = super::forget_session().map(|()| serde_json::Value::Null);
            respond(&socket, request.id, stopped);
            continue;
        }

        let socket = socket.clone();
        wasm_bindgen_futures::spawn_local(async move {
            let result = answer(request.call).await;
            respond(&socket, request.id, result);
        });
    }
}

fn respond(socket: &web_sys::WebSocket, id: u64, result: Result<serde_json::Value>) {
    let response = serde_json::to_string(&Response {
        id,
        result: result.map_err(EngineError::from),
    })
    .expect("a response should serialize");
    socket
        .send_with_str(&response)
        .expect("the harness connection should accept the response");
}

async fn answer(call: Call) -> Result<serde_json::Value> {
    tracing::info!(target: "moksha_engine", ?call, "The harness calls");
    match call {
        Call::Setup {
            esplora_url,
            monero_node,
            maker,
            env_config,
            mnemonic,
        } => setup(esplora_url, monero_node, maker, *env_config, mnemonic).await,
        Call::Sync => {
            wallet()?.sync().await?;
            Ok(serde_json::Value::Null)
        }
        Call::Balance => Ok(wallet()?.balance().await?.to_sat().into()),
        Call::TransactionFee { txid } => {
            wallet()?.sync().await?;
            let txid = txid.to_string();
            let transaction = crate::open_wallet::bitcoin()?
                .transactions(HashMap::new())?
                .into_iter()
                .find(|transaction| transaction.txid == txid)
                .with_context(|| format!("Transaction {txid} not found"))?;
            let fee_sats = transaction
                .fee_sats
                .with_context(|| format!("Could not calculate the fee of {txid}"))?;
            Ok(fee_sats.into())
        }
        Call::SpendingTransactions => {
            let transactions = wallet()?.wallet_spending_transactions().await?;
            Ok(transactions
                .iter()
                .map(|transaction| bitcoin::consensus::encode::serialize_hex(&**transaction))
                .collect::<Vec<_>>()
                .into())
        }
        Call::WaitUntilConfirmed {
            txid,
            script,
            confirmations,
        } => {
            wallet()?
                .subscribe_to(Box::new(Watched { txid, script }))
                .await
                .wait_until_confirmed_with(confirmations)
                .await?;
            Ok(serde_json::Value::Null)
        }
        Call::Start {
            swap_id,
            btc_sats,
            monero_receive_address,
        } => to_json(start(swap_id, btc_sats, &monero_receive_address).await?),
        Call::Step { swap_id } => to_json(step(swap_id).await?),
        Call::Resume { swap_id } => to_json(resume(swap_id).await?),
        Call::AbortSwapSetup { swap_id } => {
            let mut swap = take(swap_id)?;
            let aborted = swap.event_loop_handle.abort_swap_setup().await;
            SWAPS.with(|swaps| swaps.borrow_mut().insert(swap_id, swap));
            aborted?;
            Ok(serde_json::Value::Null)
        }
        Call::RecoveredSwaps => Ok(serde_json::to_value(
            RECOVERED.with(|recovered| recovered.borrow().clone()),
        )?),
        Call::State { swap_id } => {
            let State::Bob(state) = database()?.get_state(swap_id).await? else {
                bail!("Swap {swap_id} is a maker's swap, not a taker's");
            };
            to_json(state)
        }
        Call::PeerId { swap_id } => Ok(database()?.get_peer_id(swap_id).await?.to_base58().into()),
        Call::Addresses { peer_id } => {
            let peer_id = peer_id.parse().context("Not a peer id")?;
            let addresses = database()?.get_addresses(peer_id).await?;
            Ok(addresses
                .iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>()
                .into())
        }
        Call::MoneroAddressPool { swap_id } => Ok(serde_json::to_value(
            database()?.get_monero_address_pool(swap_id).await?,
        )?),
        Call::ApolloProgress { swap_id } => Ok(serde_json::to_value(
            database()?.get_apollo_progress(swap_id).await?,
        )?),
        Call::Disconnect => bail!("Disconnect is handled in the read loop"),
    }
}

async fn setup(
    esplora_url: String,
    monero_node: MoneroNodeUrl,
    maker: MakerMultiaddr,
    env_config: env::Config,
    mnemonic: Option<String>,
) -> Result<serde_json::Value> {
    if ENVIRONMENT.with(|slot| slot.borrow().is_some()) {
        bail!("The remote Bob is already set up");
    }
    HARNESS_ENV.set(Some(env_config));

    crate::engine::start(RemoteEmitter);
    let replacement = crate::engine::swap_driver_handle()?
        .begin_wallet_replacement()
        .await?;
    let (mnemonic, origin) = if let Some(words) = mnemonic {
        let mnemonic = words
            .trim()
            .parse::<Mnemonic>()
            .context("Not a valid BIP39 mnemonic")?;
        (mnemonic, SeedOrigin::Provided)
    } else {
        (crate::seeds::generate()?, SeedOrigin::Generated)
    };
    let words = mnemonic.to_string();
    crate::open_wallet::init(
        mnemonic,
        origin,
        WalletSettings {
            esplora_urls: vec![esplora_url],
            sync_servers: SyncServerUrls::default(),
            network: Network::Regtest,
            monero_double_spend_safe_confirmations: env_config
                .monero_double_spend_safe_confirmations,
            enable_apollo: true,
        },
        replacement,
        &RemoteEmitter,
    )
    .await
    .context("Could not create the wallet")?;

    ENVIRONMENT.with(|slot| {
        slot.borrow_mut()
            .replace(Environment { maker, monero_node });
    });

    let ready = Ready {
        address: wallet()?.new_address().await?.to_string(),
        mnemonic: words,
    };
    Ok(serde_json::to_value(ready)?)
}

async fn start(swap_id: Uuid, btc_sats: u64, monero_receive_address: &str) -> Result<BobState> {
    let environment = environment()?;
    let (mut session, maker) = super::connect(
        std::slice::from_ref(&environment.maker),
        Default::default(),
        &RemoteEmitter,
    )
    .await?;
    let mut handle = session
        .handle
        .swap_handle(maker.peer_id, swap_id)
        .await
        .context("Could not open a swap channel to the maker")?;
    let quote = handle
        .request_quote()
        .await
        .context("The maker would not quote")?;
    let prepared = super::new_swap::prepare_new_swap(
        &session,
        &maker,
        swap_id,
        quote,
        btc_sats,
        std::slice::from_ref(&environment.monero_node),
        monero_receive_address,
        None,
        &RemoteEmitter,
    )
    .await?;
    super::admission::admit_maker(&mut session.handle, &maker, &RemoteEmitter).await?;

    keep(super::driver::driver_swap(
        session, handle, swap_id, prepared, None,
    )?)
}

async fn resume(swap_id: Uuid) -> Result<BobState> {
    let environment = environment()?;
    let mut session = super::session::session(Default::default(), &RemoteEmitter).await?;

    let maker = super::session::maker_address(std::slice::from_ref(&environment.maker))?;
    for address in &maker.multiaddrs {
        session
            .db
            .insert_address(maker.peer_id, address.clone())
            .await
            .context("Could not record the maker's address")?;
    }
    let (handle, prepared) = super::resumed_swap::prepare_resumed_swap(
        &mut session,
        swap_id,
        &[environment.monero_node.as_str().to_owned()],
    )
    .await?;

    keep(super::driver::driver_swap(
        session, handle, swap_id, prepared, None,
    )?)
}

fn keep(swap: swap_bob::Swap) -> Result<BobState> {
    let state = swap.state.clone();
    SWAPS.with(|swaps| swaps.borrow_mut().insert(swap.id, swap));
    Ok(state)
}

fn take(swap_id: Uuid) -> Result<swap_bob::Swap> {
    SWAPS
        .with(|swaps| swaps.borrow_mut().remove(&swap_id))
        .with_context(|| format!("No swap {swap_id} here; another call may be using it"))
}

async fn step(swap_id: Uuid) -> Result<BobState> {
    let mut swap = take(swap_id)?;

    let mut checks = 0;
    let state = swap_bob::run_swap_until(&mut swap, |_| {
        checks += 1;
        checks > 1
    })
    .await?;

    SWAPS.with(|swaps| swaps.borrow_mut().insert(swap_id, swap));
    Ok(state)
}

struct Watched {
    txid: bitcoin::Txid,
    script: bitcoin::ScriptBuf,
}

impl bitcoin_wallet::Watchable for Watched {
    fn id(&self) -> bitcoin::Txid {
        self.txid
    }

    fn script(&self) -> bitcoin::ScriptBuf {
        self.script.clone()
    }
}

fn database() -> Result<moksha_swap_db::AutomergeDatabase> {
    crate::storage::swap_database()
}

fn environment() -> Result<Environment> {
    ENVIRONMENT
        .with(|slot| slot.borrow().clone())
        .context("The harness did not set the remote Bob up")
}

fn wallet() -> Result<Arc<dyn bitcoin_wallet::BitcoinWallet>> {
    let env_config = super::env_config()?;
    moksha_bitcoin_wallet::handle(
        crate::open_wallet::bitcoin()?,
        crate::open_wallet::apollo_enabled()?,
        &env_config,
        RemoteEmitter,
    )
}

fn to_json(state: BobState) -> Result<serde_json::Value> {
    serde_json::to_value(state).context("Could not serialize the Bob state")
}

async fn open(url: &str) -> Result<(web_sys::WebSocket, mpsc::UnboundedReceiver<String>)> {
    let socket = web_sys::WebSocket::new(url)
        .map_err(|error| anyhow::anyhow!("Could not open {url}: {error:?}"))?;
    let (messages, received) = mpsc::unbounded();
    let (opened, open) = oneshot::channel::<()>();

    let on_message = Closure::<dyn FnMut(web_sys::MessageEvent)>::new({
        let messages = messages.clone();
        move |event: web_sys::MessageEvent| {
            let Some(text) = event.data().as_string() else {
                web_sys::console::error_1(&"The harness sent a non-text message".into());
                return;
            };
            let _ = messages.unbounded_send(text);
        }
    });
    let mut opened = Some(opened);
    let on_open = Closure::<dyn FnMut(web_sys::Event)>::new(move |_| {
        if let Some(opened) = opened.take() {
            let _ = opened.send(());
        }
    });
    let on_close = Closure::<dyn FnMut(web_sys::Event)>::new(move |_| {
        messages.close_channel();
    });
    socket.set_onmessage(Some(on_message.as_ref().unchecked_ref()));
    socket.set_onopen(Some(on_open.as_ref().unchecked_ref()));
    socket.set_onclose(Some(on_close.as_ref().unchecked_ref()));
    on_message.forget();
    on_open.forget();
    on_close.forget();

    open.await
        .with_context(|| format!("The connection to {url} closed before it opened"))?;
    Ok((socket, received))
}

#[derive(Clone, Copy)]
struct RemoteEmitter;

impl Emitter for RemoteEmitter {
    fn emit(&self, event: EngineEvent) {
        match &event {
            EngineEvent::CliLog(log) => {
                web_sys::console::log_1(&log.buffer.trim_end().into());
            }
            EngineEvent::ApolloRecovered { swap_ids } => {
                RECOVERED.with(|recovered| recovered.borrow_mut().extend(swap_ids));
            }
            _ => {}
        }
    }
}

impl swap_bob::EventLoopEmitter for RemoteEmitter {
    fn emit_peer_connection_change(
        &self,
        peer_id: libp2p::PeerId,
        change: swap_p2p::observe::ConnectionChange,
    ) {
        crate::channel::peer_connections::emit_peer_connection_change(self, peer_id, change);
    }

    fn emit_quotes_progress(
        &self,
        peers: Vec<(
            libp2p::PeerId,
            swap_p2p::protocols::quotes_cached::QuoteStatus,
        )>,
    ) {
        crate::channel::emit_quotes_progress(self, peers);
    }
}

#[async_trait::async_trait]
impl swap_bob::progress::SwapProgressEmitter for RemoteEmitter {
    fn emit_swap_progress_event(
        &self,
        _swap_id: Uuid,
        _event: swap_bob::progress::TauriSwapProgressEvent,
    ) {
    }

    async fn request_bitcoin_approval(
        &self,
        _details: swap_bob::progress::LockBitcoinDetails,
        _timeout_secs: u64,
    ) -> Result<bool> {
        bail!("The remote Bob does not run the product's start flow")
    }
}
