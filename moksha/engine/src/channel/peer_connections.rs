use core::time::Duration;
use moksha_protocol::{Emitter, EngineEvent};
use std::cell::RefCell;
use std::collections::HashMap;
use tokio::sync::watch;

#[derive(Clone, Debug, Default)]
pub(crate) struct PeerConnection {
    pub(crate) connected: bool,
    dial_failure: Option<DialFailure>,
    dial_failures: u64,
    pub(crate) next_dial_at_ms: Option<f64>,
}

#[derive(Clone, Debug)]
pub(crate) struct DialFailure {
    pub(crate) number: u64,
    pub(crate) error: String,
}

thread_local! {
    static PEER_CONNECTIONS: RefCell<HashMap<libp2p::PeerId, watch::Sender<PeerConnection>>> = RefCell::new(HashMap::new());
}

impl PeerConnection {
    pub(crate) fn failed_dial(&self) -> Option<&DialFailure> {
        self.dial_failure
            .as_ref()
            .filter(|_failure| !self.connected)
    }
}

pub(crate) fn peer_connection_receiver(peer_id: libp2p::PeerId) -> watch::Receiver<PeerConnection> {
    with_peer_connection(peer_id, watch::Sender::subscribe)
}

pub(crate) fn clear_peer_connections() {
    PEER_CONNECTIONS.with(|connections| connections.borrow_mut().clear());
}

pub(crate) fn emit_peer_connection_change<E: Emitter>(
    emitter: &E,
    peer_id: libp2p::PeerId,
    change: swap_p2p::observe::ConnectionChange,
) {
    match &change {
        swap_p2p::observe::ConnectionChange::Connection(status) => {
            let connected = *status == swap_p2p::observe::ConnectionStatus::Connected;
            update_peer_connection(peer_id, |connection| {
                if connection.connected == connected {
                    return false;
                }
                tracing::info!(target: "moksha_engine", connected, "Maker connection changed");
                connection.connected = connected;
                if connected {
                    connection.dial_failure = None;
                    connection.next_dial_at_ms = None;
                }
                true
            });
        }
        swap_p2p::observe::ConnectionChange::DialError(error) => {
            update_peer_connection(peer_id, |connection| {
                if connection.dial_failure.is_none() {
                    tracing::warn!(target: "moksha_engine", "Maker dial failed");
                }
                connection.dial_failures += 1;
                connection.dial_failure = Some(DialFailure {
                    number: connection.dial_failures,
                    error: error.clone(),
                });
                true
            });
        }
        swap_p2p::observe::ConnectionChange::LastAddress(_) => {}
    }
    emitter.emit(EngineEvent::PeerConnection {
        peer_id: peer_id.to_string(),
        change,
    });
}

pub(crate) fn emit_redial_scheduled<E: Emitter>(
    emitter: &E,
    peer_id: libp2p::PeerId,
    next_dial_in: Duration,
) {
    let next_dial_in_ms = next_dial_in.as_secs_f64() * 1_000.0;
    update_peer_connection(peer_id, |connection| {
        connection.next_dial_at_ms = Some(now_ms() + next_dial_in_ms);
        false
    });
    emitter.emit(EngineEvent::PeerRedialScheduled {
        peer_id: peer_id.to_string(),
        next_dial_in_ms,
    });
}

fn update_peer_connection(
    peer_id: libp2p::PeerId,
    modify: impl FnOnce(&mut PeerConnection) -> bool,
) {
    with_peer_connection(peer_id, |sender| {
        sender.send_if_modified(modify);
    });
}

fn with_peer_connection<T>(
    peer_id: libp2p::PeerId,
    work: impl FnOnce(&watch::Sender<PeerConnection>) -> T,
) -> T {
    PEER_CONNECTIONS.with(|connections| {
        work(
            connections
                .borrow_mut()
                .entry(peer_id)
                .or_insert_with(|| watch::channel(PeerConnection::default()).0),
        )
    })
}

fn now_ms() -> f64 {
    moksha_time::now_micros() as f64 / 1_000.0
}
