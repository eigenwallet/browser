pub mod bob;
mod lazy_store;

use anyhow::Result;
use libp2p::{Multiaddr, PeerId};

#[async_trait::async_trait]
pub trait WormholeStore {
    async fn store_wormhole(&self, peer: PeerId, address: Multiaddr, active: bool) -> Result<()>;
    async fn get_wormhole(&self, peer: PeerId) -> Result<Option<(Multiaddr, bool)>>;
    async fn get_all_wormholes(&self) -> Result<Vec<(PeerId, Multiaddr)>>;
}
