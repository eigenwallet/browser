use moksha_protocol::{Emitter, EngineEvent};
use std::cell::RefCell;
use std::collections::HashMap;

thread_local! {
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
