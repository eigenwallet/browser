use anyhow::{anyhow, bail, Context as _, Result};
use core::time::Duration;
use futures::channel::oneshot;
use moksha_protocol::{
    Emitter, EngineEvent, EnginePeerQuoteProgress, LockBitcoinApproval, MemoryUsage,
    SwapSetupErrorKind, SwapStartContext, SwapStartRequest, SwapStartResponse, SwapStartStep,
    WalletSetupRequest, WalletSetupResponse, WalletSetupStep,
};
use std::cell::RefCell;
use std::collections::HashMap;
use swap_bob::progress::{
    LockBitcoinDetails, SwapProgressEmitter, TauriSwapProgressEvent, TauriSwapProgressEventWrapper,
};
use uuid::Uuid;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use web_sys::DedicatedWorkerGlobalScope;

pub(crate) fn memory_usage() -> MemoryUsage {
    const PAGE_BYTES: u64 = 64 * 1024;

    let pages = core::arch::wasm32::memory_size::<0>() as u64;

    MemoryUsage {
        bytes: pages * PAGE_BYTES,
    }
}

pub(crate) fn error_chain(error: &anyhow::Error) -> String {
    format!("{error:#}")
}

#[derive(Clone, Copy)]
pub struct WorkerEmitter;

impl WorkerEmitter {
    pub(crate) fn try_emit(event: &EngineEvent) -> Result<()> {
        let json = serde_json::to_string(event).context("Could not serialize an engine event")?;
        let scope = js_sys::global()
            .dyn_into::<DedicatedWorkerGlobalScope>()
            .map_err(|_| anyhow!("The engine is not running in a dedicated Worker"))?;
        scope
            .post_message(&JsValue::from_str(&json))
            .map_err(|error| anyhow!("Could not post an engine event to the page: {error:?}"))
    }
}

impl Emitter for WorkerEmitter {
    fn emit(&self, event: EngineEvent) {
        if let Err(error) = Self::try_emit(&event) {
            web_sys::console::error_1(&JsValue::from_str(&format!(
                "Could not emit an engine event: {error:#}"
            )));
        }
    }
}

struct Pending<T>(RefCell<HashMap<String, oneshot::Sender<T>>>);

impl<T> Pending<T> {
    fn new() -> Self {
        Self(RefCell::new(HashMap::new()))
    }

    fn park(&self, request_id: String) -> oneshot::Receiver<T> {
        let (responder, answer) = oneshot::channel();
        self.0.borrow_mut().insert(request_id, responder);

        answer
    }

    fn take(&self, request_id: &str) -> Option<oneshot::Sender<T>> {
        self.0.borrow_mut().remove(request_id)
    }
}

thread_local! {
    static PENDING_APPROVALS: Pending<bool> = Pending::new();
    static PENDING_SETUP: Pending<WalletSetupResponse> = Pending::new();
    static PENDING_SWAP_START: Pending<SwapStartResponse> = Pending::new();
    static PEER_CONNECTIONS: RefCell<HashMap<libp2p::PeerId, tokio::sync::watch::Sender<bool>>> = RefCell::new(HashMap::new());
}

pub(crate) fn peer_connection_receiver(
    peer_id: libp2p::PeerId,
) -> tokio::sync::watch::Receiver<bool> {
    PEER_CONNECTIONS.with(|connections| {
        connections
            .borrow_mut()
            .entry(peer_id)
            .or_insert_with(|| tokio::sync::watch::channel(false).0)
            .subscribe()
    })
}

pub(crate) fn clear_peer_connections() {
    PEER_CONNECTIONS.with(|connections| connections.borrow_mut().clear());
}

pub(crate) fn resolve_approval(request_id: &str, accept: bool) -> Result<()> {
    let responder = PENDING_APPROVALS
        .with(|pending| pending.take(request_id))
        .with_context(|| format!("No approval is pending under {request_id}"))?;

    responder
        .send(accept)
        .map_err(|_| anyhow!("The engine had already stopped waiting for approval {request_id}"))
}

pub(crate) fn resolve_setup(request_id: &str, response: WalletSetupResponse) -> Result<()> {
    let responder = PENDING_SETUP
        .with(|pending| pending.take(request_id))
        .with_context(|| format!("No wallet-setup step is pending under {request_id}"))?;

    responder
        .send(response)
        .map_err(|_| anyhow!("The engine had already stopped waiting for setup step {request_id}"))
}

pub(crate) fn resolve_swap_start(request_id: &str, response: SwapStartResponse) -> Result<()> {
    let responder = PENDING_SWAP_START
        .with(|pending| pending.take(request_id))
        .with_context(|| format!("No swap-start step is pending under {request_id}"))?;

    responder.send(response).map_err(|_| {
        anyhow!("The engine had already stopped waiting for swap-start step {request_id}")
    })
}

pub(crate) fn emit_swap_start_step<E: Emitter>(emitter: &E, flow_id: &str, step: SwapStartStep) {
    emitter.emit(EngineEvent::SwapStart(SwapStartRequest {
        flow_id: flow_id.to_owned(),
        request_id: None,
        step,
        answered: false,
    }));
}

pub(crate) async fn await_swap_start_approval<E: Emitter>(
    emitter: &E,
    flow_id: &str,
    details: LockBitcoinDetails,
    context: SwapStartContext,
    timeout_secs: u64,
) -> Result<bool> {
    let swap_id = details.swap_id;
    let request_id = Uuid::new_v4().to_string();
    let expiration_ts = moksha_time::now_secs() + timeout_secs;
    let step = SwapStartStep::Approve {
        details: details.clone(),
        context: context.clone(),
        expiration_ts,
        answer: None,
    };
    let answer = PENDING_SWAP_START.with(|pending| pending.park(request_id.clone()));

    emitter.emit(EngineEvent::SwapStart(SwapStartRequest {
        flow_id: flow_id.to_owned(),
        request_id: Some(request_id.clone()),
        step: step.clone(),
        answered: false,
    }));

    let response = swap_p2p::timer::timeout(Duration::from_secs(timeout_secs), answer).await;

    PENDING_SWAP_START.with(|pending| pending.take(&request_id));

    let accept = matches!(response, Ok(Ok(SwapStartResponse::Approval(true))));

    emitter.emit(EngineEvent::SwapStart(SwapStartRequest {
        flow_id: flow_id.to_owned(),
        request_id: Some(request_id),
        step: SwapStartStep::Approve {
            details,
            context,
            expiration_ts,
            answer: Some(accept),
        },
        answered: true,
    }));

    match response {
        Ok(Ok(_)) => {
            if !accept {
                crate::setup_error::record_stop_before_lock(swap_id, None);
            }
            Ok(accept)
        }
        Ok(Err(_dropped)) => bail!("The swap-start approval was dropped without an answer"),
        Err(_elapsed) => {
            crate::setup_error::record_stop_before_lock(
                swap_id,
                Some(SwapSetupErrorKind::OfferExpired),
            );
            Ok(false)
        }
    }
}

pub(crate) async fn await_setup_response<E: Emitter>(
    emitter: &E,
    step: WalletSetupStep,
) -> Result<WalletSetupResponse> {
    let request_id = Uuid::new_v4().to_string();
    let answer = PENDING_SETUP.with(|pending| pending.park(request_id.clone()));

    tracing::info!(target: "moksha_engine", %request_id, ?step, "Waiting for the user to answer a wallet-setup step");

    emitter.emit(EngineEvent::WalletSetup(WalletSetupRequest {
        request_id: request_id.clone(),
        step: step.clone(),
        answered: false,
    }));

    let response = answer.await.map_err(|_dropped| {
        PENDING_SETUP.with(|pending| pending.take(&request_id));

        anyhow!("The wallet-setup step {request_id} was dropped without an answer")
    })?;

    tracing::info!(target: "moksha_engine", %request_id, ?response, "The user answered a wallet-setup step");

    emitter.emit(EngineEvent::WalletSetup(WalletSetupRequest {
        request_id,
        step,
        answered: true,
    }));

    Ok(response)
}

pub(crate) async fn await_bitcoin_approval<E: Emitter>(
    emitter: &E,
    details: LockBitcoinDetails,
    timeout_secs: u64,
) -> Result<bool> {
    let swap_id = details.swap_id;
    let request_id = Uuid::new_v4().to_string();
    let expiration_ts = moksha_time::now_secs() + timeout_secs;
    let answer = PENDING_APPROVALS.with(|pending| pending.park(request_id.clone()));

    tracing::info!(
        target: "moksha_engine",
        %request_id,
        btc_lock_amount = %details.btc_lock_amount,
        btc_network_fee = %details.btc_network_fee,
        xmr_receive_amount = %details.xmr_receive_amount,
        btc_amnesty_amount = %details.btc_amnesty_amount,
        has_full_refund_signature = details.has_full_refund_signature,
        "Waiting for the user to approve the Bitcoin lock; the amnesty amount is only refundable \
         with the maker's cooperation",
    );

    emitter.emit(EngineEvent::LockBitcoinApproval(LockBitcoinApproval {
        request_id: request_id.clone(),
        details: details.clone(),
        expiration_ts,
        answer: None,
    }));

    let response = swap_p2p::timer::timeout(Duration::from_secs(timeout_secs), answer).await;

    PENDING_APPROVALS.with(|pending| pending.take(&request_id));

    let accept = matches!(response, Ok(Ok(true)));
    tracing::info!(target: "moksha_engine", %request_id, accept, "Resolved the Bitcoin lock approval");

    emitter.emit(EngineEvent::LockBitcoinApproval(LockBitcoinApproval {
        request_id,
        details,
        expiration_ts,
        answer: Some(accept),
    }));

    match response {
        Ok(Ok(accept)) => {
            if !accept {
                crate::setup_error::record_stop_before_lock(swap_id, None);
            }
            Ok(accept)
        }
        Ok(Err(_dropped)) => bail!("The approval request was dropped without an answer"),
        Err(_elapsed) => {
            crate::setup_error::record_stop_before_lock(
                swap_id,
                Some(SwapSetupErrorKind::OfferExpired),
            );
            Ok(false)
        }
    }
}

pub(crate) fn emit_peer_connection_change<E: Emitter>(
    emitter: &E,
    peer_id: libp2p::PeerId,
    change: swap_p2p::observe::ConnectionChange,
) {
    tracing::info!(target: "moksha_engine", %peer_id, ?change, "Peer connection changed");
    if let swap_p2p::observe::ConnectionChange::Connection(status) = &change {
        let connected = *status == swap_p2p::observe::ConnectionStatus::Connected;
        PEER_CONNECTIONS.with(|connections| {
            connections
                .borrow_mut()
                .entry(peer_id)
                .or_insert_with(|| tokio::sync::watch::channel(false).0)
                .send_if_modified(|current| {
                    if *current == connected {
                        return false;
                    }
                    *current = connected;
                    true
                });
        });
    }
    emitter.emit(EngineEvent::PeerConnection {
        peer_id: peer_id.to_string(),
        change,
    });
}

pub(crate) fn emit_quotes_progress<E: Emitter>(
    emitter: &E,
    peers: Vec<(
        libp2p::PeerId,
        swap_p2p::protocols::quotes_cached::QuoteStatus,
    )>,
) {
    emitter.emit(EngineEvent::QuotesProgress {
        peers: peers
            .into_iter()
            .map(|(peer_id, quote_status)| EnginePeerQuoteProgress {
                peer_id: peer_id.to_string(),
                quote_status,
            })
            .collect(),
    });
}

impl swap_bob::EventLoopEmitter for WorkerEmitter {
    fn emit_peer_connection_change(
        &self,
        peer_id: libp2p::PeerId,
        change: swap_p2p::observe::ConnectionChange,
    ) {
        emit_peer_connection_change(self, peer_id, change);
    }

    fn emit_redial_scheduled(&self, peer_id: libp2p::PeerId, next_dial_in: Duration) {
        self.emit(EngineEvent::PeerRedialScheduled {
            peer_id: peer_id.to_string(),
            next_dial_in_ms: next_dial_in.as_secs_f64() * 1_000.0,
        });
    }

    fn emit_quotes_progress(
        &self,
        peers: Vec<(
            libp2p::PeerId,
            swap_p2p::protocols::quotes_cached::QuoteStatus,
        )>,
    ) {
        emit_quotes_progress(self, peers);
    }
}

#[async_trait::async_trait]
impl SwapProgressEmitter for WorkerEmitter {
    fn emit_swap_progress_event(&self, swap_id: Uuid, event: TauriSwapProgressEvent) {
        self.emit(EngineEvent::SwapProgress(TauriSwapProgressEventWrapper {
            swap_id,
            event,
        }));
    }

    async fn request_bitcoin_approval(
        &self,
        details: LockBitcoinDetails,
        timeout_secs: u64,
    ) -> Result<bool> {
        await_bitcoin_approval(self, details, timeout_secs).await
    }
}
