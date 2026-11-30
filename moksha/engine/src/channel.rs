use anyhow::{anyhow, Context as _, Result};
use core::time::Duration;
use moksha_protocol::{
    Emitter, EngineEvent, EnginePeerQuoteProgress, MemoryUsage, SwapStartRequest, SwapStartStep,
};
use swap_bob::progress::{
    LockBitcoinDetails, SwapProgressEmitter, TauriSwapProgressEvent, TauriSwapProgressEventWrapper,
};
use uuid::Uuid;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use web_sys::DedicatedWorkerGlobalScope;

pub(crate) mod peer_connections;
pub(crate) mod pending;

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

pub(crate) fn emit_swap_start_step<E: Emitter>(emitter: &E, flow_id: &str, step: SwapStartStep) {
    emitter.emit(EngineEvent::SwapStart(SwapStartRequest {
        flow_id: flow_id.to_owned(),
        request_id: None,
        step,
        answered: false,
    }));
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
        peer_connections::emit_peer_connection_change(self, peer_id, change);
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
        pending::await_bitcoin_approval(self, details, timeout_secs).await
    }
}
