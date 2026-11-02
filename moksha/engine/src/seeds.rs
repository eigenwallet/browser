use crate::{document::Document, document_keys::SeedDocumentKey, wallet::fingerprint};
use anyhow::{bail, Context, Result};
use automerge::{transaction::Transactable, ActorId, ReadDoc, ScalarValue, Value, ROOT};
use bdk_wallet::bitcoin::Network;
use bip39::Mnemonic;
use serde::{Deserialize, Serialize};
use std::{cell::RefCell, collections::BTreeSet};
use typeshare::typeshare;

const SEEDS_FILE: &str = "eigenwallet-seeds.automerge";

thread_local! {
    static SEEDS: RefCell<Option<SeedStore>> = const { RefCell::new(None) };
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
            document: Document::open(name, ActorId::random()).await?,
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
            .change(|document| {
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

    fn list(&self, network: Network) -> Result<Vec<RememberedWallet>> {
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
                    RememberedWallet {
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
            .change(|document| document.delete(ROOT, encoded_key).map_err(Into::into))
            .await
            .context("Could not forget this wallet")
    }

    async fn actor_id(&self) -> Result<ActorId> {
        self.document
            .change(|document| {
                if let Some(actor) = actor_at(document)? {
                    return Ok(actor);
                }
                let bytes = crate::wallet::rand_entropy::<16>()?;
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

pub async fn list(network: Network) -> Result<Vec<RememberedWallet>> {
    store().await?.list(network)
}

pub async fn open(network: Network, id: &str) -> Result<Mnemonic> {
    store().await?.open_seed(network, id)
}

pub async fn forget(network: Network, id: &str) -> Result<()> {
    store().await?.forget(network, id).await
}

pub(crate) async fn actor_id() -> Result<ActorId> {
    store().await?.actor_id().await
}

async fn store() -> Result<SeedStore> {
    let cached = SEEDS.with(|slot| {
        let mut slot = slot.borrow_mut();
        slot.take_if(|store| store.document.read(|_| Ok(())).is_err());
        slot.clone()
    });
    if let Some(store) = cached {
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

#[typeshare]
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct RememberedWallet {
    pub id: String,
    pub created_at_ms: f64,
}

#[cfg(test)]
mod tests {
    use super::*;
    use automerge::AutoCommit;

    const WORDS: &str =
        "start muffin output title parent broccoli below zero juice parent square rhythm";
    const OTHER: &str =
        "legal winner thank year wave sausage worth useful legal winner thank yellow";

    fn mnemonic(words: &str) -> Mnemonic {
        words.parse().expect("a valid test phrase")
    }

    fn name() -> String {
        format!("seed-test-{}", uuid::Uuid::new_v4())
    }

    async fn assert_seed_operations_preserve_order_and_creation_time() {
        let store = SeedStore::open(&name()).await.expect("open seed store");
        store
            .remember(Network::Testnet, &mnemonic(OTHER), 20.0)
            .await
            .expect("remember newer seed");
        store
            .remember(Network::Testnet, &mnemonic(WORDS), 10.0)
            .await
            .expect("remember older seed");
        store
            .remember(Network::Testnet, &mnemonic(WORDS), 30.0)
            .await
            .expect("ignore duplicate seed");

        let wallets = store.list(Network::Testnet).expect("list seeds");
        assert_eq!(wallets[0].id, fingerprint(&mnemonic(WORDS)));
        assert_eq!(wallets[0].created_at_ms, 10.0);
        assert_eq!(
            store
                .open_seed(Network::Testnet, &wallets[0].id)
                .expect("open seed"),
            mnemonic(WORDS)
        );
        store
            .forget(Network::Testnet, &wallets[0].id)
            .await
            .expect("forget seed");
        assert_eq!(store.list(Network::Testnet).expect("list seeds").len(), 1);
    }

    async fn assert_actor_ids_are_profile_local_and_survive_reload() {
        let first_name = name();
        let second_name = name();
        let first = SeedStore::open(&first_name)
            .await
            .expect("open first profile");
        let first_actor = first.actor_id().await.expect("create first actor");
        drop(first);
        let first = SeedStore::open(&first_name)
            .await
            .expect("reload first profile");
        assert_eq!(
            first.actor_id().await.expect("reload first actor"),
            first_actor
        );

        let second = SeedStore::open(&second_name)
            .await
            .expect("open second profile");
        assert_ne!(
            second.actor_id().await.expect("create second actor"),
            first_actor
        );
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn concurrent_seed_and_actor_disagreement_is_rejected_exhaustively() {
        let seed_key = SeedDocumentKey::RememberedSeed {
            network: Network::Testnet,
            id: "forked-seed".to_owned(),
        };
        let left_seed = serde_json::to_string(&StoredSeed {
            mnemonic: mnemonic(WORDS).to_string(),
            created_at_ms: 1.0,
        })
        .expect("encode left seed");
        let right_seed = serde_json::to_string(&StoredSeed {
            mnemonic: mnemonic(OTHER).to_string(),
            created_at_ms: 2.0,
        })
        .expect("encode right seed");
        let left = seed_change(1, |document| {
            document
                .put(ROOT, seed_key.encode().expect("encode seed key"), left_seed)
                .expect("put left seed");
            document
                .put(
                    ROOT,
                    SeedDocumentKey::DeviceActor
                        .encode()
                        .expect("encode actor key"),
                    ScalarValue::Bytes(vec![1; 16]),
                )
                .expect("put left actor");
        });
        let right = seed_change(2, |document| {
            document
                .put(
                    ROOT,
                    seed_key.encode().expect("encode seed key"),
                    right_seed,
                )
                .expect("put right seed");
            document
                .put(
                    ROOT,
                    SeedDocumentKey::DeviceActor
                        .encode()
                        .expect("encode actor key"),
                    ScalarValue::Bytes(vec![2; 16]),
                )
                .expect("put right actor");
        });

        for document in [merge_changes(&left, &right), merge_changes(&right, &left)] {
            let seed_error = string_at_optional(&document, &seed_key)
                .expect_err("reject concurrent remembered seeds");
            let rendered = format!("{seed_error:#}");
            assert!(!rendered.contains("muffin"), "{rendered}");
            assert!(!rendered.contains("winner"), "{rendered}");
            assert!(actor_at(&document).is_err());
        }
    }

    fn seed_change(
        actor_byte: u8,
        operation: impl FnOnce(&mut AutoCommit),
    ) -> Vec<automerge::Change> {
        let mut document = AutoCommit::new().with_actor(ActorId::from([actor_byte; 16]));
        operation(&mut document);
        document.commit();
        document.get_changes(&[])
    }

    fn merge_changes(first: &[automerge::Change], second: &[automerge::Change]) -> AutoCommit {
        let mut document = AutoCommit::new();
        document
            .apply_changes(first.iter().cloned().chain(second.iter().cloned()))
            .expect("merge forked seed documents");
        document
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn debug_output_never_contains_the_seed() {
        let stored = StoredSeed {
            mnemonic: mnemonic(WORDS).to_string(),
            created_at_ms: 1.0,
        };
        let rendered = format!("{stored:?}");
        assert!(!rendered.contains("muffin"), "{rendered}");
        assert!(rendered.contains("REDACTED"), "{rendered}");
    }

    mod browser_tests {
        use super::*;

        #[wasm_bindgen_test::wasm_bindgen_test]
        #[ignore = "requires browser storage fixture"]
        async fn seed_operations_preserve_order_and_creation_time() {
            assert_seed_operations_preserve_order_and_creation_time().await;
        }

        #[wasm_bindgen_test::wasm_bindgen_test]
        #[ignore = "requires browser storage fixture"]
        async fn actor_ids_are_profile_local_and_survive_reload() {
            assert_actor_ids_are_profile_local_and_survive_reload().await;
        }
    }
}
