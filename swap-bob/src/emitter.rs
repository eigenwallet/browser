use libp2p::PeerId;
use std::time::Duration;
use swap_p2p::observe;
use swap_p2p::protocols::quotes_cached::QuoteStatus;

pub trait EventLoopEmitter: Send + Sync + 'static {
    fn emit_peer_connection_change(&self, peer_id: PeerId, change: observe::ConnectionChange);

    fn emit_redial_scheduled(&self, _peer_id: PeerId, _next_dial_in: Duration) {}

    fn emit_quotes_progress(&self, peers: Vec<(PeerId, QuoteStatus)>);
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
}

impl EventLoopEmitter for () {
    fn emit_peer_connection_change(&self, _: PeerId, _: observe::ConnectionChange) {}

    fn emit_quotes_progress(&self, _: Vec<(PeerId, QuoteStatus)>) {}
}
