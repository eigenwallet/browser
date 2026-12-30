use anyhow::{anyhow, Context as _, Result};
use core::time::Duration;
use moksha_protocol::{
    Emitter, EngineEvent, EnginePeerQuoteProgress, MemoryUsage, SwapStartProgress,
    SwapStartRequest, SwapStartStep,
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
        let message = match event {
            EngineEvent::WalletBackup(_) => serde_wasm_bindgen::to_value(event)
                .map_err(|error| anyhow!("Could not serialize a wallet backup: {error}"))?,
            _ => serde_json::to_string(event)
                .context("Could not serialize an engine event")?
                .into(),
        };
        let scope = js_sys::global()
            .dyn_into::<DedicatedWorkerGlobalScope>()
            .map_err(|_| anyhow!("The engine is not running in a dedicated Worker"))?;
        scope
            .post_message(&message)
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

pub(crate) fn emit_swap_start_progress<E: Emitter>(
    emitter: &E,
    swap_id: Uuid,
    progress: SwapStartProgress,
) {
    emitter.emit(EngineEvent::SwapStartProgress {
        swap_id: swap_id.to_string(),
        progress,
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
        peer_connections::emit_peer_connection_change(self, peer_id, change);
    }

    fn emit_redial_scheduled(&self, peer_id: libp2p::PeerId, next_dial_in: Duration) {
        peer_connections::emit_redial_scheduled(self, peer_id, next_dial_in);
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

    fn emit_swap_setup_progress(
        &self,
        _peer_id: libp2p::PeerId,
        swap_id: Uuid,
        progress: swap_p2p::protocols::swap_setup::bob::SwapSetupProgress,
    ) {
        emit_swap_start_progress(self, swap_id, SwapStartProgress::SwapSetup(progress));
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
