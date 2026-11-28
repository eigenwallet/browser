use super::*;
use automerge::AutoCommit;

const WORDS: &str =
    "start muffin output title parent broccoli below zero juice parent square rhythm";
const OTHER: &str = "legal winner thank year wave sausage worth useful legal winner thank yellow";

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

fn seed_change(actor_byte: u8, operation: impl FnOnce(&mut AutoCommit)) -> Vec<automerge::Change> {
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
    async fn seed_operations_preserve_order_and_creation_time() {
        moksha_test_storage::install();
        assert_seed_operations_preserve_order_and_creation_time().await;
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn actor_ids_are_profile_local_and_survive_reload() {
        moksha_test_storage::install();
        assert_actor_ids_are_profile_local_and_survive_reload().await;
    }
}
