use libp2p::core::muxing::StreamMuxerBox;
use libp2p::core::transport::Boxed;
use libp2p::swarm::NetworkBehaviour;
use libp2p::{PeerId, Swarm, identity};
use swap_p2p::defaults::IDLE_CONNECTION_TIMEOUT;

pub fn new<B>(
    identity: identity::Keypair,
    transport: Boxed<(PeerId, StreamMuxerBox)>,
    behaviour: B,
) -> Swarm<B>
where
    B: NetworkBehaviour,
{
    let peer_id = identity.public().to_peer_id();
    let config = config().with_idle_connection_timeout(IDLE_CONNECTION_TIMEOUT);

    Swarm::new(transport, behaviour, peer_id, config)
}

#[cfg(not(target_arch = "wasm32"))]
fn config() -> libp2p::swarm::Config {
    libp2p::swarm::Config::with_tokio_executor()
}

#[cfg(target_arch = "wasm32")]
fn config() -> libp2p::swarm::Config {
    libp2p::swarm::Config::with_wasm_executor()
}
