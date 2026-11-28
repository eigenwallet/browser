use anyhow::{Context, Result};
use libp2p::identity;

const NETWORK_IDENTITY_DOMAIN: &[u8] = b"eigenwallet/moksha-engine/libp2p-identity/v1";

pub fn network_identity(seed: &[u8; 64]) -> Result<identity::Keypair> {
    use bitcoin::hashes::{sha256, Hash, HashEngine};

    let mut engine = sha256::Hash::engine();
    engine.input(NETWORK_IDENTITY_DOMAIN);
    engine.input(seed);

    let mut key = sha256::Hash::from_engine(engine).to_byte_array();

    identity::Keypair::ed25519_from_bytes(&mut key)
        .context("Failed to derive the network identity from the wallet seed")
}
