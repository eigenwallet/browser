pub mod alice;

use std::sync::Arc;

use anyhow::Result;
use libp2p::PeerId;

pub use swap_bob::wormhole::{WormholeStore, bob};
use tor_hscrypto::pk::HsIdKeypair;
use tor_hsservice::RunningOnionService;

/// Port used for per-peer wormhole onion services.
///
/// Source of truth shared between the behaviour and the transport.
pub const WORMHOLE_PORT: u16 = 9939;

/// Request sent from the behaviour to the wrapper transport to spawn a
/// dedicated onion service for a peer.
pub struct ServiceRequest {
    pub keypair: HsIdKeypair,
    pub peer_id: PeerId,
}

/// Sent from the transport back to the behaviour after a service is spawned.
pub struct ServiceHandle {
    pub peer_id: PeerId,
    pub service: Arc<RunningOnionService>,
}

/// Provides trust information about peers (Alice side).
#[async_trait::async_trait]
pub trait PeerTrust {
    /// Returns peers that have committed real funds to a swap whose latest
    /// state update occurred within the last `freshness_hours`. Older swaps
    /// are ignored.
    async fn peers_with_financially_relevant_swap(
        &self,
        freshness_hours: u64,
    ) -> Result<Vec<PeerId>>;
}
