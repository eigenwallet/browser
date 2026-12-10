use crate::channel::pending::await_swap_start_approval;
use crate::channel::{emit_swap_start_progress, emit_swap_start_step};
use crate::open_wallet;
use crate::swap_drivers::{DriverCancellation, DriverExit, SwapDriverHandle};
use anyhow::{bail, ensure, Context, Result};
use driver::{run_retrying, SwapHandleRelease};
use futures::channel::{mpsc, oneshot};
use futures::{FutureExt, StreamExt};
use moksha_p2p::transport;
use moksha_protocol::{
    Emitter, EngineEvent, MakerMultiaddr, MoneroNodeUrl, SwapStartContext, SwapStartProgress,
    SwapStartStep,
};
use moksha_swap_db::AutomergeDatabase;
use new_swap::run_started_swap;
use quotes::{emit_cached_quotes, emit_retained_quote, poll_http_quotes, subscribed_quote};
use resumed_swap::resume_attempt;
use session::connect;
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use swap_bob::{DisabledProtocols, EventLoopHandle, SwapProgressEmitter};
use swap_core::monero::MoneroAddressPool;
use swap_env::env::{self, GetConfig};
use swap_machine::bob::BobState;
use swap_machine::common::Database;
use swap_p2p::protocols::quote::BidQuote;
use uuid::Uuid;

#[derive(Clone)]
struct StartFlowEmitter<E> {
    inner: E,
    flow_id: String,
    context: SwapStartContext,
    initiation: InitiationFinisher,
    crossed_run: Arc<AtomicBool>,
    approval_requested: Arc<AtomicBool>,
}

type FinishInitiationRequest = (Uuid, oneshot::Sender<Result<()>>);

#[derive(Clone)]
struct InitiationFinisher {
    sender: mpsc::UnboundedSender<FinishInitiationRequest>,
}

impl InitiationFinisher {
    async fn finish(&self, swap_id: Uuid) -> Result<()> {
        let (reply, response) = oneshot::channel();
        self.sender
            .unbounded_send((swap_id, reply))
            .map_err(|_| anyhow::anyhow!("The initiation-finisher task has stopped"))?;
        response
            .await
            .context("The initiation-finisher task stopped without answering")?
    }
}

impl<E: Emitter> Emitter for StartFlowEmitter<E> {
    fn emit(&self, event: EngineEvent) {
        let swap_start_report = matches!(event, EngineEvent::SwapStartProgress { .. });
        if swap_start_report && self.approval_requested.load(Ordering::SeqCst) {
            return;
        }
        self.inner.emit(event);
    }
}

#[async_trait::async_trait]
impl<E> SwapProgressEmitter for StartFlowEmitter<E>
where
    E: Emitter + SwapProgressEmitter + Clone + Send + Sync + 'static,
{
    fn emit_swap_progress_event(
        &self,
        swap_id: Uuid,
        event: swap_bob::progress::TauriSwapProgressEvent,
    ) {
        if let swap_bob::progress::TauriSwapProgressEvent::CheckingMoneroNodeConnectivity = event {
            emit_swap_start_progress(self, swap_id, SwapStartProgress::CheckingMoneroNode);
        }
        self.inner.emit_swap_progress_event(swap_id, event);
    }

    async fn request_bitcoin_approval(
        &self,
        details: swap_bob::progress::LockBitcoinDetails,
        timeout_secs: u64,
    ) -> Result<bool> {
        let swap_id = details.swap_id;
        self.approval_requested.store(true, Ordering::SeqCst);
        let accept = await_swap_start_approval(
            self,
            &self.flow_id,
            details,
            self.context.clone(),
            timeout_secs,
        )
        .await?;

        if accept {
            self.initiation
                .finish(swap_id)
                .await
                .context("Failed to release initiation lock")?;
            self.crossed_run.store(true, Ordering::SeqCst);
            emit_swap_start_step(
                self,
                &self.flow_id,
                SwapStartStep::Run {
                    swap_id: swap_id.to_string(),
                },
            );
        }

        Ok(accept)
    }
}

#[derive(Clone)]
struct Session {
    db: Arc<AutomergeDatabase>,
    wallet: Arc<dyn bitcoin_wallet::BitcoinWallet>,
    bitcoin: moksha_bitcoin_wallet::BitcoinWallet,
    enable_apollo: bool,
    handle: EventLoopHandle,
    env_config: env::Config,
}

pub(crate) struct EngineSession {
    session: Session,

    disabled: DisabledProtocols,

    #[allow(dead_code)]
    shutdown: oneshot::Sender<()>,
}

pub(crate) struct MakerSubscription {
    peer_id: libp2p::PeerId,
    #[allow(dead_code)]
    stop: oneshot::Sender<()>,
    #[allow(dead_code)]
    stop_http_quotes: Option<oneshot::Sender<()>>,
}

thread_local! {
    static LATEST_QUOTES: RefCell<HashMap<libp2p::PeerId, BidQuote>> = RefCell::new(HashMap::new());
}

pub(crate) fn forget_quotes() {
    LATEST_QUOTES.with(|quotes| quotes.borrow_mut().clear());
    crate::channel::peer_connections::clear_peer_connections();
}

pub(crate) fn forget_session() -> Result<()> {
    forget_quotes();

    let stopped = crate::open_wallet::with_open(|open| {
        drop(open.maker.borrow_mut().take());

        open.session.borrow_mut().take()
    })?;
    if stopped.is_some() {
        tracing::debug!(target: "moksha_engine", "Stopped the event loop");
    }

    Ok(())
}

pub async fn subscribe_maker(
    maker_addrs: &[MakerMultiaddr],
    quote_url: Option<&str>,
    emitter: &(impl Emitter + swap_bob::EventLoopEmitter + Clone + 'static),
) -> Result<()> {
    let quote_url = quote_url
        .map(url::Url::parse)
        .transpose()
        .context("The maker's quote URL is invalid")?;

    let wallet = crate::open_wallet::open()?;
    let (mut session, maker) = connect(maker_addrs, Default::default(), emitter).await?;

    for address in &maker.multiaddrs {
        session
            .db
            .insert_address(maker.peer_id, address.clone())
            .await
            .context("Could not record the maker's address")?;
    }

    session
        .handle
        .refresh()
        .await
        .context("Could not refresh the maker quote")?;

    let mut quotes = session.handle.cached_quotes();
    let (stop, mut stopped) = oneshot::channel();

    wallet.if_still_open(|open| {
        open.maker.borrow_mut().replace(MakerSubscription {
            peer_id: maker.peer_id,
            stop,
            stop_http_quotes: quote_url
                .map(|url| poll_http_quotes(url, maker.peer_id, emitter.clone())),
        });
    })?;

    emitter.emit(EngineEvent::MakerSubscribed {
        maker: maker_addrs[0].clone(),
        peer_id: maker.peer_id.to_string(),
    });
    if !emit_cached_quotes(&quotes, maker.peer_id, emitter) {
        emit_retained_quote(maker.peer_id, emitter);
    }

    let emitter = emitter.clone();
    wasm_bindgen_futures::spawn_local(async move {
        loop {
            let result = {
                let changed = quotes.changed().fuse();
                futures::pin_mut!(changed);

                futures::select_biased! {
                    _ = (&mut stopped).fuse() => None,
                    result = changed => Some(result),
                }
            };
            let Some(Ok(())) = result else {
                return;
            };

            emit_cached_quotes(&quotes, maker.peer_id, &emitter);
        }
    });

    Ok(())
}

pub async fn solve_captcha(
    maker_addrs: &[MakerMultiaddr],
    emitter: &(impl Emitter + swap_bob::EventLoopEmitter + Clone + 'static),
) -> Result<()> {
    let (mut session, maker) = connect(maker_addrs, Default::default(), emitter).await?;
    let emitter = emitter.clone();
    let taker = open_wallet::identity()?;
    wasm_bindgen_futures::spawn_local(async move {
        let result = transport::ensure_lease(&maker, &taker, false, &emitter).await;
        let result = match result {
            Ok(()) => session
                .handle
                .refresh()
                .await
                .context("Could not redial the maker after CAPTCHA authorization"),
            Err(error) => Err(error),
        };
        emitter.emit(EngineEvent::CaptchaRequestSettled {
            error: result.err().map(|error| format!("{error:#}")),
        });
    });
    Ok(())
}

fn initiation_finisher(handle: SwapDriverHandle) -> InitiationFinisher {
    let (sender, mut requests) = mpsc::unbounded::<FinishInitiationRequest>();
    wasm_bindgen_futures::spawn_local(async move {
        while let Some((swap_id, reply)) = requests.next().await {
            let outcome = handle.finish_initiation(swap_id).await;
            if reply.send(outcome).is_err() {
                tracing::debug!(
                    target: "moksha_engine",
                    %swap_id,
                    "The initiating driver stopped before its lock-release acknowledgement"
                );
            }
        }
    });
    InitiationFinisher { sender }
}

pub(crate) fn env_config() -> Result<env::Config> {
    #[cfg(test)]
    if let Some(config) = remote_bob::harness_env_config() {
        ensure!(
            config.bitcoin_network == open_wallet::network()?,
            "The harness environment is for {}, but the wallet is for {}",
            config.bitcoin_network,
            open_wallet::network()?
        );
        return Ok(config);
    }

    let mut config = match open_wallet::network()? {
        bitcoin::Network::Bitcoin => env::Mainnet::get_config(),
        bitcoin::Network::Testnet => env::Testnet::get_config(),
        bitcoin::Network::Regtest => env::Regtest::get_config(),
        other => bail!("There is no swap environment for {other}"),
    };
    let confirmations = open_wallet::monero_double_spend_safe_confirmations()?;
    ensure!(
        (1..=config.monero_finality_confirmations).contains(&confirmations),
        "The Monero lock needs between 1 and {} confirmations, not {confirmations}",
        config.monero_finality_confirmations
    );
    config.monero_double_spend_safe_confirmations = confirmations;
    Ok(config)
}

pub(crate) fn parse_refund_address(
    network: bitcoin::Network,
    address: Option<&str>,
) -> Result<Option<bitcoin::Address>> {
    let Some(address) = address.map(str::trim).filter(|address| !address.is_empty()) else {
        return Ok(None);
    };
    let parsed = address
        .parse::<bitcoin::Address<bitcoin::address::NetworkUnchecked>>()
        .map_err(|_| StartSwapError::BitcoinAddress {
            address: address.to_owned(),
        })?
        .require_network(network)
        .map_err(|_| StartSwapError::BitcoinAddressNetwork {
            address: address.to_owned(),
            network,
        })?;

    Ok(Some(parsed))
}

pub struct StartSwapRequest {
    pub maker_addrs: Vec<MakerMultiaddr>,
    pub btc_sats: u64,
    pub monero_nodes: Vec<MoneroNodeUrl>,
    pub monero_receive_address: String,
    pub bitcoin_refund_address: Option<String>,
    pub website_origin: Option<String>,
}

pub async fn start_flow<E>(
    swap_id: Uuid,
    flow_id: Uuid,
    cancellation: DriverCancellation,
    driver_handle: SwapDriverHandle,
    request: StartSwapRequest,
    emitter: &E,
) -> Result<DriverExit>
where
    E: Emitter + SwapProgressEmitter + swap_bob::EventLoopEmitter + Clone + Send + Sync + 'static,
{
    let StartSwapRequest {
        maker_addrs,
        btc_sats,
        monero_nodes,
        monero_receive_address,
        bitcoin_refund_address,
        website_origin,
    } = request;
    let quote = subscribed_quote(&maker_addrs)?;
    let crossed_run = Arc::new(AtomicBool::new(false));
    let retry_nodes: Vec<String> = monero_nodes
        .iter()
        .map(|node| node.as_str().to_owned())
        .collect();
    let flow_emitter = StartFlowEmitter {
        inner: emitter.clone(),
        flow_id: flow_id.to_string(),
        context: SwapStartContext {
            website_origin,
            bitcoin_refund_address: bitcoin_refund_address
                .as_deref()
                .map(str::trim)
                .filter(|address| !address.is_empty())
                .map(str::to_owned),
        },
        initiation: initiation_finisher(driver_handle),
        crossed_run: crossed_run.clone(),
        approval_requested: Arc::new(AtomicBool::new(false)),
    };
    let mut first = Some(FirstStartAttempt {
        maker_addrs,
        quote,
        btc_sats,
        monero_nodes,
        monero_receive_address,
        bitcoin_refund_address,
        emitter: flow_emitter,
    });
    let retry_emitter = emitter.clone();

    run_retrying(swap_id, cancellation, emitter, move |releases| {
        if let Some(first) = first.take() {
            let crossed_run = crossed_run.clone();
            return async move {
                let outcome = first.run(swap_id, releases).await;
                outcome.map_err(|error| {
                    if crossed_run.load(Ordering::SeqCst) {
                        backoff::Error::transient(error)
                    } else {
                        backoff::Error::permanent(error)
                    }
                })
            }
            .boxed_local();
        }

        let monero_nodes = retry_nodes.clone();
        let emitter = retry_emitter.clone();
        async move {
            resume_attempt(
                swap_id,
                &monero_nodes,
                Default::default(),
                emitter,
                releases,
            )
            .await
            .map_err(backoff::Error::transient)
        }
        .boxed_local()
    })
    .await
}

struct FirstStartAttempt<E> {
    maker_addrs: Vec<MakerMultiaddr>,
    quote: BidQuote,
    btc_sats: u64,
    monero_nodes: Vec<MoneroNodeUrl>,
    monero_receive_address: String,
    bitcoin_refund_address: Option<String>,
    emitter: StartFlowEmitter<E>,
}

impl<E> FirstStartAttempt<E>
where
    E: Emitter + SwapProgressEmitter + swap_bob::EventLoopEmitter + Clone + Send + Sync + 'static,
{
    async fn run(self, swap_id: Uuid, releases: SwapHandleRelease) -> Result<()> {
        let (mut session, maker) =
            connect(&self.maker_addrs, Default::default(), &self.emitter.inner).await?;
        releases.install(session.handle.clone(), swap_id)?;
        let outcome = async {
            let swap = session
                .handle
                .swap_handle(maker.peer_id, swap_id)
                .await
                .context("Could not open a swap channel to the maker")?;
            run_started_swap(
                session,
                maker,
                swap,
                swap_id,
                self.quote,
                self.btc_sats,
                &self.monero_nodes,
                &self.monero_receive_address,
                self.bitcoin_refund_address.as_deref(),
                &self.emitter,
            )
            .await
        }
        .await;
        releases.release(swap_id).await;
        outcome
    }
}

#[derive(Debug, thiserror::Error)]
pub(crate) enum StartSwapError {
    #[error("The selected maker is not subscribed")]
    MakerNotSubscribed,
    #[error("The selected maker has not quoted yet")]
    MakerNotQuoted,
    #[error("The maker accepts between {min} and {max} sats, not {asked}")]
    AmountOutsideLimits { min: u64, max: u64, asked: u64 },
    #[error("{address} is not a usable Monero address here")]
    MoneroAddress { address: String },
    #[error("{address} is not a Bitcoin address")]
    BitcoinAddress { address: String },
    #[error("{address} is not a Bitcoin address for {network}")]
    BitcoinAddressNetwork {
        address: String,
        network: bitcoin::Network,
    },
    #[error("Wallet storage is not durable")]
    StorageNotDurable(#[source] anyhow::Error),
}

struct PreparedSwap {
    state: BobState,
    monero_wallet: Arc<dyn swap_bob::MoneroWallet>,
    monero_receive_pool: MoneroAddressPool,
}

pub async fn resume<E>(
    swap_id: Uuid,
    cancellation: DriverCancellation,
    monero_nodes: &[String],
    disabled: swap_bob::DisabledProtocols,
    emitter: &E,
) -> Result<DriverExit>
where
    E: Emitter + SwapProgressEmitter + swap_bob::EventLoopEmitter + Clone + 'static,
{
    let monero_nodes = monero_nodes.to_vec();
    let attempt_emitter = emitter.clone();
    run_retrying(swap_id, cancellation, emitter, move |releases| {
        let monero_nodes = monero_nodes.clone();
        let emitter = attempt_emitter.clone();
        async move {
            resume_attempt(swap_id, &monero_nodes, disabled, emitter, releases)
                .await
                .map_err(backoff::Error::transient)
        }
        .boxed_local()
    })
    .await
}

mod admission;
mod driver;
mod new_swap;
mod quotes;
#[cfg(test)]
mod remote_bob;
mod resumed_swap;
mod session;
