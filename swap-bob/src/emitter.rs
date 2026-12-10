use libp2p::PeerId;
use std::time::Duration;
use swap_p2p::observe;
use swap_p2p::protocols::quotes_cached::QuoteStatus;
use swap_p2p::protocols::swap_setup::bob::SwapSetupProgress;
use uuid::Uuid;

pub trait EventLoopEmitter: Send + Sync + 'static {
    fn emit_peer_connection_change(&self, peer_id: PeerId, change: observe::ConnectionChange);

    fn emit_redial_scheduled(&self, _peer_id: PeerId, _next_dial_in: Duration) {}

    fn emit_quotes_progress(&self, peers: Vec<(PeerId, QuoteStatus)>);

    fn emit_swap_setup_progress(
        &self,
        _peer_id: PeerId,
        _swap_id: Uuid,
        _progress: SwapSetupProgress,
    ) {
    }
}

impl<T> EventLoopEmitter for Option<T>
where
    T: EventLoopEmitter,
{
    fn emit_peer_connection_change(&self, peer_id: PeerId, change: observe::ConnectionChange) {
        let Some(emitter) = self else {
            return;
        };

        emitter.emit_peer_connection_change(peer_id, change);
    }

    fn emit_redial_scheduled(&self, peer_id: PeerId, next_dial_in: Duration) {
        let Some(emitter) = self else {
            return;
        };

        emitter.emit_redial_scheduled(peer_id, next_dial_in);
    }

    fn emit_quotes_progress(&self, peers: Vec<(PeerId, QuoteStatus)>) {
        let Some(emitter) = self else {
            return;
        };

        emitter.emit_quotes_progress(peers);
    }

    fn emit_swap_setup_progress(
        &self,
        peer_id: PeerId,
        swap_id: Uuid,
        progress: SwapSetupProgress,
    ) {
        let Some(emitter) = self else {
            return;
        };

        emitter.emit_swap_setup_progress(peer_id, swap_id, progress);
    }
}

impl EventLoopEmitter for () {
    fn emit_peer_connection_change(&self, _: PeerId, _: observe::ConnectionChange) {}

    fn emit_quotes_progress(&self, _: Vec<(PeerId, QuoteStatus)>) {}
}
