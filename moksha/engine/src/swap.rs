use crate::channel::{
    await_swap_start_approval, emit_swap_start_step, Emitter, EngineEvent, MakerMultiaddr,
    MoneroNodeUrl, SwapStartContext, SwapStartStep,
};
use crate::database::AutomergeDatabase;
use crate::monero_wallet::BrowserMoneroWallet;
use swap_bob::apollo::ApolloKeys;
use crate::swap_drivers::{DriverCancellation, DriverExit, DriverRetryControl, SwapDriverHandle};
use crate::transport::{self, MakerAddress};
use crate::{btc_wallet, wallet};
use anyhow::{bail, ensure, Context, Result};
use futures::channel::{mpsc, oneshot};
use futures::future::LocalBoxFuture;
use futures::{FutureExt, StreamExt, TryFutureExt};
use std::cell::RefCell;
use std::collections::HashMap;
use std::future::Future;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use swap_bob::{Behaviour, DisabledProtocols, EventLoop, EventLoopHandle, SwapProgressEmitter};
use swap_core::monero::MoneroAddressPool;
use swap_env::env::{self, GetConfig};
use swap_machine::bob::BobState;
use swap_machine::common::{Database, State};
use swap_p2p::protocols::quote::BidQuote;
use swap_p2p::protocols::rendezvous::XmrBtcNamespace;
use uuid::Uuid;

const MAKER_ADMISSION_NETWORK_DEADLINE: Duration = Duration::from_secs(60);

#[derive(Clone)]
struct StartFlowEmitter<E> {
    inner: E,
    flow_id: String,
    context: SwapStartContext,
    initiation: InitiationFinisher,
    crossed_run: Arc<AtomicBool>,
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

struct SwapRetryWait<E> {
    swap_id: Uuid,
    control: DriverRetryControl,
    emitter: E,
}

#[derive(Clone, Default)]
struct SwapHandleRelease {
    handle: Rc<RefCell<Option<EventLoopHandle>>>,
}

impl SwapHandleRelease {
    fn install(&self, handle: EventLoopHandle, swap_id: Uuid) -> Result<()> {
        let mut slot = self.handle.borrow_mut();
        anyhow::ensure!(
            slot.is_none(),
            "Swap {swap_id} already has an event-loop handle awaiting release"
        );
        slot.replace(handle);
        Ok(())
    }

    async fn release(&self, swap_id: Uuid) {
        let handle = self.handle.borrow_mut().take();
        let Some(mut handle) = handle else {
            return;
        };
        handle.release_swap_handle(swap_id).await;
    }
}

impl<E: Emitter> Emitter for StartFlowEmitter<E> {
    fn emit(&self, event: EngineEvent) {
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
        self.inner.emit_swap_progress_event(swap_id, event);
    }

    async fn request_bitcoin_approval(
        &self,
        details: swap_bob::progress::LockBitcoinDetails,
        timeout_secs: u64,
    ) -> Result<bool> {
        let swap_id = details.swap_id;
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

impl<E> swap_bob::retry::RetryWait for SwapRetryWait<E>
where
    E: SwapProgressEmitter + Clone + 'static,
{
    fn wait(
        &mut self,
        duration: Duration,
    ) -> LocalBoxFuture<'_, Result<swap_bob::retry::RetryDirective>> {
        async move {
            let deadline = retry_deadline_ms(duration)?;
            let swap_id = self.swap_id;
            let emitter = self.emitter.clone();
            self.control
                .wait(duration, move || {
                    emitter.emit_swap_progress_event(
                        swap_id,
                        swap_bob::progress::TauriSwapProgressEvent::retrying(deadline),
                    );
                })
                .await?;
            Ok(swap_bob::retry::RetryDirective::Retry)
        }
        .boxed_local()
    }
}

#[derive(Clone)]
struct Session {
    db: Arc<AutomergeDatabase>,
    wallet: Arc<dyn bitcoin_wallet::BitcoinWallet>,
    handle: EventLoopHandle,
    env_config: env::Config,
}

struct EngineSession {
    session: Session,

    disabled: DisabledProtocols,

    #[allow(dead_code)]
    shutdown: oneshot::Sender<()>,
}

struct MakerSubscription {
    peer_id: libp2p::PeerId,
    #[allow(dead_code)]
    stop: oneshot::Sender<()>,
    #[allow(dead_code)]
    stop_http_quotes: Option<oneshot::Sender<()>>,
}

thread_local! {
    static SESSION: RefCell<Option<EngineSession>> = const { RefCell::new(None) };
    static SESSION_LOCK: Rc<futures::lock::Mutex<()>> =
        Rc::new(futures::lock::Mutex::new(()));
    static MAKER_SUBSCRIPTION: RefCell<Option<MakerSubscription>> = const { RefCell::new(None) };
    static LATEST_QUOTES: RefCell<HashMap<libp2p::PeerId, BidQuote>> = RefCell::new(HashMap::new());
}

pub(crate) fn forget_session() {
    MAKER_SUBSCRIPTION.with(|slot| slot.borrow_mut().take());
    LATEST_QUOTES.with(|quotes| quotes.borrow_mut().clear());
    crate::channel::clear_peer_connections();

    if SESSION.with(|slot| slot.borrow_mut().take()).is_some() {
        tracing::debug!(
            target: "moksha_engine",
            "Stopped the event loop; the wallet it was built from is being replaced",
        );
    }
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

    MAKER_SUBSCRIPTION.with(|slot| {
        slot.borrow_mut().replace(MakerSubscription {
            peer_id: maker.peer_id,
            stop,
            stop_http_quotes: quote_url
                .map(|url| poll_http_quotes(url, maker.peer_id, emitter.clone())),
        });
    });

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

fn poll_http_quotes<E: Emitter + 'static>(
    url: url::Url,
    maker: libp2p::PeerId,
    emitter: E,
) -> oneshot::Sender<()> {
    let (stop, mut stopped) = oneshot::channel();
    wasm_bindgen_futures::spawn_local(async move {
        loop {
            let fetched = {
                let fetch = crate::http_quote::fetch(&url, maker).fuse();
                futures::pin_mut!(fetch);
                futures::select_biased! {
                    _ = (&mut stopped).fuse() => return,
                    fetched = fetch => fetched,
                }
            };
            match fetched {
                Ok(quote) => {
                    LATEST_QUOTES.with(|quotes| quotes.borrow_mut().insert(maker, quote.clone()));
                    emitter.emit(EngineEvent::MakerQuote {
                        peer_id: maker.to_string(),
                        quote,
                    });
                }
                Err(error) => tracing::warn!(
                    target: "moksha_engine",
                    error = format!("{error:#}"),
                    "Could not fetch the maker's HTTP quote",
                ),
            }

            let sleep = swap_p2p::timer::sleep(swap_p2p::defaults::QUOTE_INTERVAL).fuse();
            futures::pin_mut!(sleep);
            futures::select_biased! {
                _ = (&mut stopped).fuse() => return,
                () = sleep => {}
            }
        }
    });
    stop
}

pub async fn solve_captcha(
    maker_addrs: &[MakerMultiaddr],
    emitter: &(impl Emitter + swap_bob::EventLoopEmitter + Clone + 'static),
) -> Result<()> {
    let (mut session, maker) = connect(maker_addrs, Default::default(), emitter).await?;
    let emitter = emitter.clone();
    wasm_bindgen_futures::spawn_local(async move {
        let result = transport::ensure_lease(&maker, false, &emitter).await;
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

fn emit_cached_quotes<E: Emitter>(
    quotes: &tokio::sync::watch::Receiver<Vec<swap_bob::QuoteWithAddress>>,
    selected_peer: libp2p::PeerId,
    emitter: &E,
) -> bool {
    let quotes: Vec<_> = quotes
        .borrow()
        .iter()
        .map(|quote| (quote.peer_id, quote.quote.clone()))
        .collect();
    let contains_selected = quotes
        .iter()
        .any(|(peer_id, _quote)| *peer_id == selected_peer);

    for (peer_id, quote) in quotes {
        LATEST_QUOTES.with(|quotes| quotes.borrow_mut().insert(peer_id, quote.clone()));
        emitter.emit(EngineEvent::MakerQuote {
            peer_id: peer_id.to_string(),
            quote,
        });
    }

    contains_selected
}

fn emit_retained_quote<E: Emitter>(peer_id: libp2p::PeerId, emitter: &E) {
    let quote = LATEST_QUOTES.with(|quotes| quotes.borrow().get(&peer_id).cloned());
    let Some(quote) = quote else {
        return;
    };

    emitter.emit(EngineEvent::MakerQuote {
        peer_id: peer_id.to_string(),
        quote,
    });
}

fn subscribed_quote(maker_addrs: &[MakerMultiaddr]) -> Result<BidQuote> {
    let maker = maker_address(maker_addrs)?;

    let subscribed = MAKER_SUBSCRIPTION.with(|slot| {
        let slot = slot.borrow();
        slot.as_ref()
            .is_some_and(|subscription| subscription.peer_id == maker.peer_id)
    });
    if !subscribed {
        bail!("The selected maker is not subscribed");
    }

    LATEST_QUOTES
        .with(|quotes| quotes.borrow().get(&maker.peer_id).cloned())
        .context("The selected maker has not quoted yet")
}

async fn session(
    disabled: DisabledProtocols,
    emitter: &(impl Emitter + swap_bob::EventLoopEmitter + Clone + 'static),
) -> Result<Session> {
    let compatible_session = || {
        SESSION.with(|slot| {
            slot.borrow()
                .as_ref()
                .filter(|running| running.disabled == disabled)
                .map(|running| running.session.clone())
        })
    };

    if let Some(session) = compatible_session() {
        return Ok(session);
    }

    let lock = SESSION_LOCK.with(Rc::clone);
    let _guard = lock.lock().await;

    if let Some(session) = compatible_session() {
        return Ok(session);
    }

    forget_session();

    let started = start_event_loop(disabled, emitter).await?;
    let session = started.session.clone();

    SESSION.with(|slot| slot.borrow_mut().replace(started));

    Ok(session)
}

async fn connect(
    maker_addrs: &[MakerMultiaddr],
    disabled: DisabledProtocols,
    emitter: &(impl Emitter + swap_bob::EventLoopEmitter + Clone + 'static),
) -> Result<(Session, MakerAddress)> {
    let maker = maker_address(maker_addrs)?;
    transport::record_captcha_peers(&maker);
    transport::hydrate_captcha_leases(&maker.multiaddrs)
        .await
        .context("Could not load the maker's CAPTCHA reconnect lease")?;
    let mut session = session(disabled, emitter).await?;

    for address in &maker.multiaddrs {
        session
            .handle
            .queue_peer_address(maker.peer_id, address.clone())
            .await
            .context("Could not record the maker's address")?;
    }

    Ok((session, maker))
}

fn maker_address(maker_addrs: &[MakerMultiaddr]) -> Result<MakerAddress> {
    MakerAddress::from_multiaddrs(
        maker_addrs
            .iter()
            .map(|address| address.as_multiaddr().clone()),
    )
}

async fn start_event_loop(
    disabled: DisabledProtocols,
    emitter: &(impl Emitter + swap_bob::EventLoopEmitter + Clone + 'static),
) -> Result<EngineSession> {
    let env_config = env_config()?;
    let wallet = btc_wallet::handle(&env_config, emitter.clone())?;

    let identity = wallet::identity()?;
    let (transport, relay) = transport::build(&identity, emitter.clone())?;

    let behaviour = Behaviour::new(
        env_config,
        wallet.clone(),
        identity.clone(),
        relay,
        XmrBtcNamespace::from_is_testnet(
            env_config.bitcoin_network != bdk_wallet::bitcoin::Network::Bitcoin,
        ),
        Vec::new(),
        env!("CARGO_PKG_VERSION"),
    );

    let swarm = swap_bob::swarm::new(identity, transport, behaviour);

    let db = Arc::new(AutomergeDatabase::open().await?);
    let (mut event_loop, handle) =
        EventLoop::new(swarm, db.clone(), Arc::new(emitter.clone()), disabled)
            .context("Could not start the event loop")?;

    let shutdown = event_loop
        .shutdown_signal()
        .context("Could not take the event loop's shutdown signal")?;

    wasm_bindgen_futures::spawn_local(async move {
        tracing::debug!(target: "moksha_engine", "Event loop task started");
        event_loop.run().await;
        tracing::debug!(target: "moksha_engine", "Event loop task stopped");
    });

    Ok(EngineSession {
        session: Session {
            db,
            wallet,
            handle,
            env_config,
        },
        disabled,
        shutdown,
    })
}

async fn until_cancelled<E, F>(
    swap_id: Uuid,
    mut cancellation: oneshot::Receiver<()>,
    emitter: &E,
    operation: F,
) -> Result<DriverExit>
where
    E: Emitter + SwapProgressEmitter + Clone,
    F: Future<Output = Result<()>>,
{
    futures::pin_mut!(operation);

    let exit = futures::select_biased! {
        outcome = operation.fuse() => match outcome {
            Ok(()) => DriverExit::Completed,
            Err(error) if error.is::<transport::CaptchaCancelled>() => DriverExit::Cancelled,
            Err(error) => return Err(error),
        },
        signal = (&mut cancellation).fuse() => {
            signal.context("The swap-driver actor dropped the cancellation sender")?;
            DriverExit::Cancelled
        }
    };

    if exit == DriverExit::Cancelled {
        tracing::info!(target: "moksha_engine", %swap_id, "Cancelled; stopping the driver");

        emitter.emit_swap_progress_event(
            swap_id,
            swap_bob::progress::TauriSwapProgressEvent::Released,
        );
    }
    Ok(exit)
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

fn stop_on_captcha_cancel(error: backoff::Error<anyhow::Error>) -> backoff::Error<anyhow::Error> {
    match error {
        backoff::Error::Transient { err, .. } if err.is::<transport::CaptchaCancelled>() => {
            backoff::Error::permanent(err)
        }
        error => error,
    }
}

fn retry_deadline_ms(duration: Duration) -> Result<u64> {
    let now_micros = wallet::now_micros();
    anyhow::ensure!(
        now_micros >= 0,
        "The browser clock is before the Unix epoch"
    );
    let now_ms = u64::try_from(now_micros / 1_000)
        .context("The browser clock cannot be represented in milliseconds")?;
    let delay_ms = u64::try_from(duration.as_millis())
        .context("The retry delay cannot be represented in milliseconds")?;
    now_ms
        .checked_add(delay_ms)
        .context("The retry deadline exceeds the Unix timestamp range")
}

async fn run_retrying<E, F>(
    swap_id: Uuid,
    cancellation: DriverCancellation,
    emitter: &E,
    operation: F,
) -> Result<DriverExit>
where
    E: Emitter + SwapProgressEmitter + Clone + 'static,
    F: FnMut(
        SwapHandleRelease,
    ) -> LocalBoxFuture<'static, Result<(), backoff::Error<anyhow::Error>>>,
{
    const RETRY_INITIAL_INTERVAL: Duration = Duration::from_secs(1);
    const RETRY_MAX_INTERVAL: Duration = Duration::from_secs(60);

    let (cancellation, retry_control) = cancellation.into_parts();
    let mut wait = SwapRetryWait {
        swap_id,
        control: retry_control,
        emitter: emitter.clone(),
    };
    let releases = SwapHandleRelease::default();
    let attempt_releases = releases.clone();
    let mut operation = operation;
    let retrying = async move {
        let outcome = swap_bob::retry::retry_with_wait(
            "Run browser taker swap",
            move || operation(attempt_releases.clone()).map_err(stop_on_captcha_cancel),
            RETRY_INITIAL_INTERVAL,
            RETRY_MAX_INTERVAL,
            &mut wait,
        )
        .await?;
        let swap_bob::retry::RetryOutcome::Succeeded(()) = outcome else {
            bail!("The browser retry wait stopped without driver cancellation");
        };
        Ok(())
    };

    let document = crate::storage::active_wallet()?;
    let outcome = until_cancelled(swap_id, cancellation, emitter, retrying).await;
    let persisted = document.wait_for_writes().await;
    releases.release(swap_id).await;
    persisted.context("Failed to settle swap document writes")?;
    outcome
}

pub(crate) fn env_config() -> Result<env::Config> {
    let mut config = match wallet::network()? {
        bdk_wallet::bitcoin::Network::Bitcoin => env::Mainnet::get_config(),
        bdk_wallet::bitcoin::Network::Testnet => env::Testnet::get_config(),
        bdk_wallet::bitcoin::Network::Regtest => env::Regtest::get_config(),
        other => bail!("There is no swap environment for {other}"),
    };
    let confirmations = wallet::monero_double_spend_safe_confirmations()?;
    ensure!(
        (1..=config.monero_finality_confirmations).contains(&confirmations),
        "The Monero lock needs between 1 and {} confirmations, not {confirmations}",
        config.monero_finality_confirmations
    );
    config.monero_double_spend_safe_confirmations = confirmations;
    Ok(config)
}

fn parse_address(env_config: &env::Config, address: &str) -> Result<monero_address::MoneroAddress> {
    monero_address::MoneroAddress::from_str(env_config.monero_network, address.trim())
        .with_context(|| format!("{address} is not a usable Monero address here"))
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
        .with_context(|| format!("{address} is not a Bitcoin address"))?
        .require_network(network)
        .with_context(|| format!("{address} is not a Bitcoin address for {network}"))?;

    Ok(Some(parsed))
}

async fn monero_wallet(
    monero_nodes: &[MoneroNodeUrl],
    monero_receive_address: monero_address::MoneroAddress,
) -> Result<Arc<dyn swap_bob::MoneroWallet>> {
    let wallet = BrowserMoneroWallet::connect(monero_nodes, monero_receive_address).await?;

    Ok(Arc::new(wallet))
}

#[cfg(test)]
pub async fn start(
    maker_addr: &MakerMultiaddr,
    btc_sats: u64,
    monero_nodes: &[MoneroNodeUrl],
    monero_receive_address: &str,
    disabled: swap_bob::DisabledProtocols,
    emitter: &(impl Emitter + SwapProgressEmitter + swap_bob::EventLoopEmitter + Clone + 'static),
) -> Result<()> {
    let (mut session, maker) = connect(std::slice::from_ref(maker_addr), disabled, emitter).await?;
    let swap_id = Uuid::new_v4();
    let (cancellation_guard, cancellation) = crate::swap_drivers::test_cancellation();
    let (cancellation, _retry) = cancellation.into_parts();
    let releases = SwapHandleRelease::default();
    releases.install(session.handle.clone(), swap_id)?;

    let document = crate::storage::active_wallet()?;

    let outcome = until_cancelled(swap_id, cancellation, emitter, async move {
        let mut swap = session
            .handle
            .swap_handle(maker.peer_id, swap_id)
            .await
            .context("Could not open a swap channel to the maker")?;

        let quote = swap
            .request_quote()
            .await
            .context("The maker would not quote")?;

        run_started_swap(
            session,
            maker,
            swap,
            swap_id,
            quote,
            btc_sats,
            monero_nodes,
            monero_receive_address,
            None,
            emitter,
        )
        .await
    })
    .await;
    let persisted = document.wait_for_writes().await;
    releases.release(swap_id).await;
    drop(cancellation_guard);
    persisted.context("Failed to settle swap document writes")?;

    outcome.map(|_| ())
}

pub async fn start_flow<E>(
    swap_id: Uuid,
    flow_id: Uuid,
    cancellation: DriverCancellation,
    driver_handle: SwapDriverHandle,
    maker_addrs: &[MakerMultiaddr],
    btc_sats: u64,
    monero_nodes: &[MoneroNodeUrl],
    monero_receive_address: &str,
    bitcoin_refund_address: Option<&str>,
    website_origin: Option<&str>,
    emitter: &E,
) -> Result<DriverExit>
where
    E: Emitter + SwapProgressEmitter + swap_bob::EventLoopEmitter + Clone + Send + Sync + 'static,
{
    let quote = subscribed_quote(maker_addrs)?;
    let crossed_run = Arc::new(AtomicBool::new(false));
    let flow_emitter = StartFlowEmitter {
        inner: emitter.clone(),
        flow_id: flow_id.to_string(),
        context: SwapStartContext {
            website_origin: website_origin.map(str::to_owned),
            bitcoin_refund_address: bitcoin_refund_address
                .map(str::trim)
                .filter(|address| !address.is_empty())
                .map(str::to_owned),
        },
        initiation: initiation_finisher(driver_handle),
        crossed_run: crossed_run.clone(),
    };
    let mut first = Some(FirstStartAttempt {
        maker_addrs: maker_addrs.to_vec(),
        quote,
        btc_sats,
        monero_nodes: monero_nodes.to_vec(),
        monero_receive_address: monero_receive_address.to_owned(),
        bitcoin_refund_address: bitcoin_refund_address.map(str::to_owned),
        emitter: flow_emitter,
    });
    let retry_nodes = monero_nodes.to_vec();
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

#[allow(clippy::too_many_arguments)]
async fn run_started_swap(
    mut session: Session,
    maker: MakerAddress,
    swap: swap_bob::SwapEventLoopHandle,
    swap_id: Uuid,
    quote: swap_p2p::protocols::quote::BidQuote,
    btc_sats: u64,
    monero_nodes: &[MoneroNodeUrl],
    monero_receive_address: &str,
    bitcoin_refund_address: Option<&str>,
    emitter: &(impl Emitter + SwapProgressEmitter + Clone + 'static),
) -> Result<()> {
    let btc = bitcoin::Amount::from_sat(btc_sats);

    if btc < quote.min_quantity || btc > quote.max_quantity {
        bail!(
            "The maker accepts between {} and {} sats, not {btc_sats}",
            quote.min_quantity.to_sat(),
            quote.max_quantity.to_sat()
        );
    }

    let monero_redeem_address = parse_address(&session.env_config, monero_receive_address)?;
    let bitcoin_refund_address =
        parse_refund_address(session.wallet.network(), bitcoin_refund_address)?;
    let monero_receive_pool = monero_redeem_address.clone().into();
    let monero_wallet = monero_wallet(monero_nodes, monero_redeem_address.clone()).await?;

    tracing::info!(
        target: "moksha_engine",
        price_sats = quote.price.to_sat(),
        btc_sats,
        "Quoted; negotiating the swap",
    );

    session
        .db
        .insert_swap_metadata(swap_id, maker.peer_id, monero_redeem_address)
        .await
        .context("Could not record this swap's maker and Monero redeem address")?;

    for address in &maker.multiaddrs {
        session
            .db
            .insert_address(maker.peer_id, address.clone())
            .await
            .context("Could not record the maker's address for this swap")?;
    }

    let change_address = session
        .wallet
        .new_address()
        .await
        .context("Could not derive a change address")?;

    let tx_apollo_fee = match wallet::apollo_enabled()? {
        true => Some(
            swap_bob::apollo::estimate_tx_apollo_fee(session.wallet.as_ref())
                .await
                .context("Could not estimate the on-chain backup fee")?,
        ),
        false => None,
    };

    let tx_lock_fee = crate::btc_wallet::swap_lock_fee(
        session.wallet.network(),
        btc,
        change_address.clone(),
        tx_apollo_fee.map(|fee| (change_address.clone(), fee)),
    )
    .await
    .context("Could not estimate the lock transaction fee")?;

    let state = BobState::Started {
        btc_amount: btc,
        change_address,
        refund_address: bitcoin_refund_address,
        tx_lock_fee,
        tx_apollo_fee,
    };

    admit_maker(&mut session.handle, &maker, emitter).await?;

    drive(
        session,
        swap,
        swap_id,
        state,
        monero_wallet,
        monero_receive_pool,
        emitter,
    )
    .await
}

pub async fn resume<E>(
    swap_id: Uuid,
    cancellation: DriverCancellation,
    monero_nodes: &[MoneroNodeUrl],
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

async fn resume_attempt<E>(
    swap_id: Uuid,
    monero_nodes: &[MoneroNodeUrl],
    disabled: swap_bob::DisabledProtocols,
    emitter: E,
    releases: SwapHandleRelease,
) -> Result<()>
where
    E: Emitter + SwapProgressEmitter + swap_bob::EventLoopEmitter + Clone + 'static,
{
    emitter.emit_swap_progress_event(
        swap_id,
        swap_bob::progress::TauriSwapProgressEvent::Resuming,
    );
    let mut session = session(disabled, &emitter).await?;
    releases.install(session.handle.clone(), swap_id)?;
    let outcome = async {
        let maker = session.db.get_peer_id(swap_id).await?;
        let maker_addresses = session.db.get_addresses(maker).await?;

        if maker_addresses.is_empty() {
            bail!("No maker address in the database for swap {swap_id}");
        }

        let maker = MakerAddress {
            peer_id: maker,
            multiaddrs: maker_addresses,
        };
        transport::record_captcha_peers(&maker);
        transport::hydrate_captcha_leases(&maker.multiaddrs)
            .await
            .context("Could not load the maker's CAPTCHA reconnect lease")?;
        for address in &maker.multiaddrs {
            session
                .handle
                .queue_peer_address(maker.peer_id, address.clone())
                .await
                .context("Could not restore the maker's address")?;
        }

        let monero_receive_pool = session.db.get_monero_address_pool(swap_id).await?;
        let monero_redeem_address = monero_receive_pool
            .iter()
            .find_map(|labeled| labeled.address())
            .with_context(|| {
                format!("No concrete Monero receive address stored for swap {swap_id}")
            })?;
        let monero_wallet = monero_wallet(monero_nodes, monero_redeem_address).await?;

        let State::Bob(state) = session.db.get_state(swap_id).await? else {
            bail!("Swap {swap_id} is a maker's swap, not a taker's");
        };

        tracing::info!(target: "moksha_engine", %swap_id, %state, "Resuming the swap");

        let swap = session
            .handle
            .swap_handle(maker.peer_id, swap_id)
            .await
            .context("Could not open a swap channel to the maker")?;

        admit_maker(&mut session.handle, &maker, &emitter).await?;

        drive(
            session,
            swap,
            swap_id,
            state,
            monero_wallet,
            monero_receive_pool,
            &emitter,
        )
        .await
    }
    .await;
    releases.release(swap_id).await;
    outcome
}

enum MakerAdmission {
    Connected,
    LeaseRefused,
}

async fn admit_maker<E>(
    handle: &mut EventLoopHandle,
    maker: &MakerAddress,
    emitter: &E,
) -> Result<()>
where
    E: Emitter,
{
    if transport::guarded_lease_scopes(&maker.multiaddrs).is_empty() {
        return Ok(());
    }

    loop {
        let refusals = transport::captcha_refusal_receivers(&maker.multiaddrs);
        transport::ensure_lease(maker, true, emitter).await?;
        let connection = crate::channel::peer_connection_receiver(maker.peer_id);
        handle
            .refresh()
            .await
            .context("Could not redial the maker after CAPTCHA authorization")?;

        let admission = crate::deadline::within(
            "the maker connection",
            MAKER_ADMISSION_NETWORK_DEADLINE,
            wait_for_maker_admission(connection, refusals),
        )
        .await;
        match admission {
            Ok(Ok(MakerAdmission::Connected)) => return Ok(()),
            Ok(Ok(MakerAdmission::LeaseRefused)) => continue,
            Ok(Err(error)) => return Err(error),
            Err(error) => {
                tracing::warn!(
                    target: "moksha_engine",
                    %error,
                    peer_id = %maker.peer_id,
                    "The maker did not connect after CAPTCHA authorization",
                );
                return Ok(());
            }
        }
    }
}

async fn wait_for_maker_admission(
    mut connection: tokio::sync::watch::Receiver<bool>,
    refusals: Vec<tokio::sync::watch::Receiver<u64>>,
) -> Result<MakerAdmission> {
    let connected = async move {
        loop {
            if *connection.borrow() {
                return Ok(MakerAdmission::Connected);
            }
            connection
                .changed()
                .await
                .context("The maker connection status channel closed")?;
        }
    }
    .fuse();
    let mut refusals = refusals
        .into_iter()
        .map(|mut refusal| async move {
            refusal
                .changed()
                .await
                .context("The CAPTCHA lease refusal channel closed")?;
            Ok(MakerAdmission::LeaseRefused)
        })
        .collect::<futures::stream::FuturesUnordered<_>>();
    let refused = async move {
        refusals
            .next()
            .await
            .context("The maker has no guarded CAPTCHA lease scope")?
    }
    .fuse();
    futures::pin_mut!(connected, refused);

    futures::select_biased! {
        result = connected => result,
        result = refused => result,
    }
}

#[allow(clippy::too_many_arguments)]
async fn drive(
    session: Session,
    event_loop_handle: swap_bob::SwapEventLoopHandle,
    swap_id: Uuid,
    state: BobState,
    monero_wallet: Arc<dyn swap_bob::MoneroWallet>,
    monero_receive_pool: MoneroAddressPool,
    emitter: &(impl SwapProgressEmitter + Clone + 'static),
) -> Result<()> {
    let Session {
        db,
        wallet,
        env_config,
        ..
    } = session;
    let keys = wallet::apollo_keys()?;

    let swap = swap_bob::Swap {
        state,
        event_loop_handle,
        db,
        bitcoin_wallet: wallet,
        monero_wallet,
        env_config,
        id: swap_id,
        monero_receive_pool,
        secret_keys: keys.swap_secret_keys(swap_id),
        apollo_encryption_key: keys.apollo_encryption_key(),
        event_emitter: Some(Arc::new(emitter.clone()) as Arc<dyn SwapProgressEmitter>),
        apollo: Some(crate::apollo::handle()),
    };

    swap_bob::run(swap).await.map(|_| ())
}

pub async fn fetch_quote(
    maker_addr: &MakerMultiaddr,
    emitter: &(impl Emitter
          + swap_bob::EventLoopEmitter
          + swap_bob::progress::SwapProgressEmitter
          + Clone
          + 'static),
) -> Result<()> {
    let (mut session, maker) = connect(
        std::slice::from_ref(maker_addr),
        Default::default(),
        emitter,
    )
    .await?;

    let borrowed_id = Uuid::new_v4();
    let mut swap = session
        .handle
        .swap_handle(maker.peer_id, borrowed_id)
        .await
        .context("Could not open a channel to the maker")?;

    let quote = swap
        .request_quote()
        .await
        .context("The maker would not quote");

    session.handle.release_swap_handle(borrowed_id).await;

    emitter.emit_swap_progress_event(
        Uuid::nil(),
        swap_bob::progress::TauriSwapProgressEvent::ReceivedQuote(quote?),
    );

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use swap_bob::progress::TauriSwapProgressEvent;

    #[derive(Clone, Default)]
    struct ProgressRecorder(Arc<Mutex<Vec<TauriSwapProgressEvent>>>);

    impl Emitter for ProgressRecorder {
        fn emit(&self, _event: crate::channel::EngineEvent) {}
    }

    #[async_trait::async_trait]
    impl SwapProgressEmitter for ProgressRecorder {
        fn emit_swap_progress_event(&self, _swap_id: Uuid, event: TauriSwapProgressEvent) {
            self.0.lock().expect("the recorder lock").push(event);
        }

        async fn request_bitcoin_approval(
            &self,
            _details: swap_bob::progress::LockBitcoinDetails,
            _timeout_secs: u64,
        ) -> Result<bool> {
            bail!("The test does not answer approvals")
        }
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn a_cancelled_captcha_stops_the_driver_as_cancelled() {
        let emitter = ProgressRecorder::default();
        let (_cancel, cancellation) = crate::swap_drivers::test_cancellation();
        let (cancellation, _retry) = cancellation.into_parts();

        let exit = until_cancelled(Uuid::nil(), cancellation, &emitter, async {
            Err(anyhow::Error::from(transport::CaptchaCancelled))
                .context("Could not admit the maker")
        })
        .await
        .expect("a cancelled CAPTCHA should not fail the driver");

        assert_eq!(exit, DriverExit::Cancelled);
        assert!(matches!(
            emitter.0.lock().expect("the recorder lock").as_slice(),
            [TauriSwapProgressEvent::ReleasedEvent { .. }]
        ));
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn a_cancelled_captcha_is_not_retried() {
        let cancelled = stop_on_captcha_cancel(backoff::Error::transient(
            anyhow::Error::from(transport::CaptchaCancelled).context("Could not resume"),
        ));
        assert!(matches!(cancelled, backoff::Error::Permanent(_)));

        let failed = stop_on_captcha_cancel(backoff::Error::transient(anyhow::anyhow!(
            "The maker did not answer"
        )));
        assert!(matches!(failed, backoff::Error::Transient { .. }));
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn maker_admission_passes_an_existing_connection() {
        let (_connection_sender, connection) = tokio::sync::watch::channel(true);
        let (_refusal_sender, refusal) = tokio::sync::watch::channel(0);

        let admission = wait_for_maker_admission(connection, vec![refusal])
            .await
            .expect("the admission channels should remain open");

        assert!(matches!(admission, MakerAdmission::Connected));
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn maker_admission_observes_a_lease_refusal() {
        let (_connection_sender, connection) = tokio::sync::watch::channel(false);
        let (refusal_sender, refusal) = tokio::sync::watch::channel(0);
        refusal_sender.send_modify(|refusals| *refusals += 1);

        let admission = wait_for_maker_admission(connection, vec![refusal])
            .await
            .expect("the admission channels should remain open");

        assert!(matches!(admission, MakerAdmission::LeaseRefused));
    }
}
