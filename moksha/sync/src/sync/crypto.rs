use super::BlobId;
use anyhow::{bail, Context, Result};
use bitcoin::Network;
use chacha20poly1305::{
    aead::{Aead, KeyInit},
    ChaCha20Poly1305, Nonce,
};
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};

const SYNC_KEY_DOMAIN: &[u8] = b"eigenwallet/moksha-engine/content-addressed-sync-encryption";
const NONCE_LEN: usize = 12;

type HmacSha256 = Hmac<Sha256>;

pub(super) fn derive_key(seed: &[u8; 64], network: Network) -> [u8; 32] {
    let mut digest = Sha256::new();
    digest.update(SYNC_KEY_DOMAIN);
    digest.update([0]);
    digest.update(network.to_string().as_bytes());
    digest.update([0]);
    digest.update(seed);
    digest.finalize().into()
}

pub(super) fn encrypt(key: &[u8; 32], plaintext: &[u8]) -> Result<Vec<u8>> {
    let change = automerge::Change::from_bytes(plaintext.to_vec())
        .context("Could not derive the Automerge change hash")?;
    let mut hmac =
        <HmacSha256 as Mac>::new_from_slice(key).expect("HMAC-SHA256 accepts a 32-byte key");
    hmac.update(change.hash().as_ref());
    let digest = hmac.finalize().into_bytes();
    let mut nonce = [0_u8; NONCE_LEN];
    nonce.copy_from_slice(&digest[..NONCE_LEN]);
    let ciphertext = ChaCha20Poly1305::new(key.into())
        .encrypt(Nonce::from_slice(&nonce), plaintext)
        .map_err(|_| anyhow::anyhow!("Could not encrypt the Automerge change"))?;
    Ok([nonce.to_vec(), ciphertext].concat())
}

pub(super) fn blob_id(encrypted: &[u8]) -> [u8; 32] {
    Sha256::digest(encrypted).into()
}

fn decrypt(key: &[u8; 32], encrypted: &[u8]) -> Result<Vec<u8>> {
    let Some((nonce, ciphertext)) = encrypted.split_at_checked(NONCE_LEN) else {
        bail!("The encrypted Automerge change has no nonce");
    };
    ChaCha20Poly1305::new(key.into())
        .decrypt(Nonce::from_slice(nonce), ciphertext)
        .map_err(|_| anyhow::anyhow!("Could not decrypt the Automerge change"))
}

pub(super) enum DownloadedBlob {
    Change(Vec<u8>),
    AddressedElsewhere,
}

pub(super) fn decode_download(
    key: &[u8; 32],
    expected: BlobId,
    encrypted: &[u8],
) -> Result<DownloadedBlob> {
    anyhow::ensure!(
        blob_id(encrypted) == expected,
        "The sync server returned a blob under the wrong id"
    );
    Ok(match decrypt(key, encrypted) {
        Ok(change) => DownloadedBlob::Change(change),
        Err(_) => DownloadedBlob::AddressedElsewhere,
    })
}

#[cfg(test)]
mod tests;
