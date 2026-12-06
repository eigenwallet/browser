use crate::{document_keys::SeedDocumentKey, open_wallet::fingerprint};
use anyhow::{bail, Context, Result};
use automerge::{transaction::Transactable, ActorId, ReadDoc, ScalarValue, Value, ROOT};
use bip39::Mnemonic;
use bitcoin::Network;
use moksha_protocol::{DocumentDiagnostics, DocumentRole};
use moksha_store::document::Document;
use serde::{Deserialize, Serialize};
use std::{cell::RefCell, collections::BTreeSet};

const SEEDS_FILE: &str = "eigenwallet-seeds.automerge";

thread_local! {
    static SEEDS: RefCell<Option<SeedStore>> = const { RefCell::new(None) };
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct RememberedSeed {
    pub(crate) id: String,
    pub(crate) created_at_ms: f64,
}

#[derive(Serialize, Deserialize)]
struct StoredSeed {
    mnemonic: String,
    created_at_ms: f64,
}

impl std::fmt::Debug for StoredSeed {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("StoredSeed")
            .field("mnemonic", &"[REDACTED]")
            .field("created_at_ms", &self.created_at_ms)
            .finish()
    }
}

#[derive(Clone)]
struct SeedStore {
    document: Document,
}

impl SeedStore {
    async fn open(name: &str) -> Result<Self> {
        Ok(Self {
            document: crate::document::open(name, ActorId::random()).await?,
        })
    }

    async fn remember(
        &self,
        network: Network,
        mnemonic: &Mnemonic,
        created_at_ms: f64,
    ) -> Result<()> {
        let key = SeedDocumentKey::RememberedSeed {
            network,
            id: fingerprint(mnemonic),
        };
        let stored = serde_json::to_string(&StoredSeed {
            mnemonic: mnemonic.to_string(),
            created_at_ms,
        })
        .context("Could not serialize the remembered seed")?;

        self.document
            .change_durable(|document| {
                if string_at_optional(document, &key)?.is_some() {
                    return Ok(());
                }
                document
                    .put(ROOT, key.encode()?, stored)
                    .map_err(Into::into)
            })
            .await
            .context("Could not remember this wallet's seed")
    }

    fn list(&self, network: Network) -> Result<Vec<RememberedSeed>> {
        let mut wallets = self.document.read(|document| {
            let mut wallets = Vec::new();
            for encoded_key in document.keys(ROOT) {
                let key = SeedDocumentKey::decode(&encoded_key)
                    .with_context(|| format!("Invalid seed-document key: {encoded_key}"))?;
                let SeedDocumentKey::RememberedSeed {
                    network: candidate, ..
                } = &key
                else {
                    continue;
                };
                if candidate != &network {
                    continue;
                }
                let stored = string_at(document, &key)?;
                let stored: StoredSeed = serde_json::from_str(&stored)
                    .context("A remembered wallet is not valid JSON")?;
                let mnemonic = stored
                    .mnemonic
                    .parse::<Mnemonic>()
                    .context("A remembered wallet's stored seed is not a valid seed phrase")?;
                wallets.push((
                    RememberedSeed {
                        id: fingerprint(&mnemonic),
                        created_at_ms: stored.created_at_ms,
                    },
                    encoded_key,
                ));
            }
            Ok(wallets)
        })?;
        wallets.sort_by(|(left, left_key), (right, right_key)| {
            left.created_at_ms
                .total_cmp(&right.created_at_ms)
                .then_with(|| left_key.cmp(right_key))
        });

        Ok(wallets.into_iter().map(|(wallet, _)| wallet).collect())
    }

    fn open_seed(&self, network: Network, id: &str) -> Result<Mnemonic> {
        let key = SeedDocumentKey::RememberedSeed {
            network,
            id: id.to_owned(),
        };
        let stored = self.document.read(|document| string_at(document, &key))?;
        let stored: StoredSeed =
            serde_json::from_str(&stored).context("The remembered wallet is not valid JSON")?;
        stored
            .mnemonic
            .parse()
            .context("The remembered seed phrase is no longer valid")
    }

    async fn forget(&self, network: Network, id: &str) -> Result<()> {
        let key = SeedDocumentKey::RememberedSeed {
            network,
            id: id.to_owned(),
        };
        let encoded_key = key.encode()?;
        self.document
            .change_durable(|document| document.delete(ROOT, encoded_key).map_err(Into::into))
            .await
            .context("Could not forget this wallet")
    }

    async fn actor_id(&self) -> Result<ActorId> {
        self.document
            .change_durable(|document| {
                if let Some(actor) = actor_at(document)? {
                    return Ok(actor);
                }
                let bytes = rand_entropy::<16>()?;
                document.put(
                    ROOT,
                    SeedDocumentKey::DeviceActor.encode()?,
                    ScalarValue::Bytes(bytes.to_vec()),
                )?;
                Ok(ActorId::from(bytes))
            })
            .await
            .context("Could not store the Automerge actor id")
    }
}

pub async fn remember(network: Network, mnemonic: &Mnemonic) -> Result<()> {
    store()
        .await?
        .remember(network, mnemonic, js_sys::Date::now())
        .await
}

pub async fn list(network: Network) -> Result<Vec<RememberedSeed>> {
    store().await?.list(network)
}

pub async fn open(network: Network, id: &str) -> Result<Mnemonic> {
    store().await?.open_seed(network, id)
}

pub async fn forget(network: Network, id: &str) -> Result<()> {
    store().await?.forget(network, id).await
}

pub(crate) async fn diagnostics() -> Result<DocumentDiagnostics> {
    let stats = store().await?.document.diagnostics().await?;
    Ok(crate::storage_diagnostics::document_diagnostics(
        DocumentRole::Seeds,
        SEEDS_FILE.to_owned(),
        stats,
    ))
}

pub(crate) async fn actor_id() -> Result<ActorId> {
    store().await?.actor_id().await
}

async fn store() -> Result<SeedStore> {
    if let Some(store) = SEEDS.with(|slot| slot.borrow().clone()) {
        return Ok(store);
    }
    let store = SeedStore::open(SEEDS_FILE).await?;
    SEEDS.with(|slot| slot.borrow_mut().replace(store.clone()));
    Ok(store)
}

fn string_at(document: &automerge::AutoCommit, key: &SeedDocumentKey) -> Result<String> {
    string_at_optional(document, key)?.context("No remembered wallet with that id")
}

fn string_at_optional(
    document: &automerge::AutoCommit,
    key: &SeedDocumentKey,
) -> Result<Option<String>> {
    let encoded_key = key.encode()?;
    let mut candidates = BTreeSet::new();
    for (value, _) in document.get_all(ROOT, &encoded_key)? {
        let Value::Scalar(value) = value else {
            bail!("The remembered seed at {encoded_key} is a container");
        };
        let ScalarValue::Str(value) = value.as_ref() else {
            bail!("The remembered seed at {encoded_key} is not text");
        };
        candidates.insert(value.to_string());
    }
    anyhow::ensure!(
        candidates.len() <= 1,
        "The remembered seed at {encoded_key} has concurrent values"
    );
    Ok(candidates.into_iter().next())
}

fn actor_at(document: &automerge::AutoCommit) -> Result<Option<ActorId>> {
    let encoded_key = SeedDocumentKey::DeviceActor.encode()?;
    let mut actors = BTreeSet::new();
    for (value, _) in document.get_all(ROOT, &encoded_key)? {
        let Value::Scalar(value) = value else {
            bail!("The stored Automerge actor id is a container");
        };
        let ScalarValue::Bytes(bytes) = value.as_ref() else {
            bail!("The stored Automerge actor id is not bytes");
        };
        anyhow::ensure!(
            bytes.len() == 16,
            "The stored Automerge actor id is not 16 bytes"
        );
        actors.insert(bytes.clone());
    }
    anyhow::ensure!(
        actors.len() <= 1,
        "The stored Automerge actor id has concurrent values"
    );
    Ok(actors.into_iter().next().map(ActorId::from))
}

pub(crate) fn generate() -> Result<Mnemonic> {
    let entropy: [u8; 16] = rand_entropy()?;

    Mnemonic::from_entropy(&entropy).context("Failed to generate a seed phrase")
}

pub(crate) fn rand_entropy<const N: usize>() -> Result<[u8; N]> {
    let mut bytes = [0u8; N];
    getrandom::fill(&mut bytes).context("No entropy available")?;
    Ok(bytes)
}

#[cfg(test)]
mod tests;
