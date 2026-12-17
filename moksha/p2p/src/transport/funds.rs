use super::*;
use bitcoin::hashes::{sha256, Hash};
use bitcoin::{Network, OutPoint, TxOut};
use utxo_ownership_proof::{Challenge, OwnershipProof};

type ProveFunds = fn(PeerId, &FundsRequest) -> Result<Vec<(OutPoint, TxOut, OwnershipProof)>>;

#[derive(Clone)]
pub struct AdmissionKeys {
    pub identity: identity::Keypair,
    pub prove: ProveFunds,
    pub funds_updates: watch::Receiver<()>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct UtxoProofOffer {
    maker_peer_id: String,
    nonce: String,
    expires_at: u64,
    min_sats: u64,
    min_confirmations: u32,
    max_inputs: u32,
}

#[derive(Serialize)]
pub(super) struct ProvenUtxo {
    outpoint: OutPoint,
    value: u64,
    script_pubkey: bitcoin::ScriptBuf,
    #[serde(flatten)]
    proof: OwnershipProof,
}

const CHALLENGE_PURPOSE: &str = "moksha-guard/bitcoin-funds/v1";

pub struct FundsRequest {
    request_id: Uuid,
    nonce: [u8; 32],
    maker_peer_id: PeerId,
    pub min_sats: u64,
    pub min_confirmations: u32,
    pub max_inputs: u32,
}

impl FundsRequest {
    pub fn challenge(&self, network: Network) -> Challenge {
        let mut context = Vec::with_capacity(116);
        context.extend_from_slice(sha256::Hash::hash(CHALLENGE_PURPOSE.as_bytes()).as_byte_array());
        context.extend_from_slice(self.request_id.as_bytes());
        context.extend_from_slice(&self.nonce);
        context.extend_from_slice(
            sha256::Hash::hash(self.maker_peer_id.to_string().as_bytes()).as_byte_array(),
        );
        context.extend_from_slice(&network.magic().to_bytes());
        utxo_ownership_proof::challenge(&context)
    }
}

impl UtxoProofOffer {
    pub(super) async fn after_sync(
        self,
        mut proof: PeerProof,
        request_id: &str,
    ) -> Option<ClientControl> {
        while proof.keys.funds_updates.changed().await.is_ok() {
            match self.submission(&proof, request_id) {
                Ok(Some(utxos)) => {
                    return Some(ClientControl::SubmitUtxoProof {
                        request_id: request_id.to_owned(),
                        utxos,
                        peer_signature: None,
                    })
                }
                Ok(None) => continue,
                Err(_) => {
                    tracing::warn!("Could not prepare the UTXO proof");
                    break;
                }
            }
        }
        None
    }

    pub(super) fn submission(
        &self,
        proof: &PeerProof,
        request_id: &str,
    ) -> Result<Option<Vec<ProvenUtxo>>> {
        ensure!(self.maker_peer_id == proof.maker.to_string(), "Wrong maker");
        ensure!(
            self.expires_at as f64 > js_sys::Date::now() / 1000.,
            "Expired proof offer"
        );
        ensure!(
            self.min_sats > 0 && self.max_inputs > 0,
            "Invalid UTXO limits"
        );
        let request = FundsRequest {
            maker_peer_id: proof.maker,
            request_id: Uuid::parse_str(request_id)?,
            nonce: <[u8; 32]>::from_hex(&self.nonce)?,
            min_sats: self.min_sats,
            min_confirmations: self.min_confirmations,
            max_inputs: self.max_inputs.min(10),
        };
        let coins = (proof.keys.prove)(proof.keys.identity.public().to_peer_id(), &request)?;
        if coins.is_empty() {
            return Ok(None);
        }
        let utxos = coins
            .into_iter()
            .map(|(outpoint, output, proof)| ProvenUtxo {
                outpoint,
                value: output.value.to_sat(),
                script_pubkey: output.script_pubkey,
                proof,
            })
            .collect();
        Ok(Some(utxos))
    }
}
