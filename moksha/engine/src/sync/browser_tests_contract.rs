use super::*;

#[wasm_bindgen_test::wasm_bindgen_test]
async fn persisted_sync_contract() {
    use automerge::{transaction::Transactable, ActorId, AutoCommit, ROOT};

    let seed = [42_u8; 64];
    let server = ServerId([1_u8; 32]);
    let mainnet = derive_key(&seed, Network::Bitcoin);
    let testnet = derive_key(&seed, Network::Testnet);
    let mut encrypted_document = AutoCommit::new().with_actor(ActorId::from([8_u8; 16]));
    encrypted_document
        .put(ROOT, "network", "change")
        .expect("write another network's change");
    encrypted_document.commit();
    let change = encrypted_document
        .get_last_local_change()
        .expect("read another network's change")
        .raw_bytes()
        .to_vec();
    let other_network = encrypt(&mainnet, &change).expect("encrypt another network's change");
    assert!(decrypt(&testnet, &other_network).is_err());

    let name = format!("sync-contract-{}", uuid::Uuid::new_v4());
    let actor = ActorId::from([9_u8; 16]);
    let document = Document::open(&name, actor.clone())
        .await
        .expect("open synchronized document");
    document
        .change(|document| document.put(ROOT, "local", "change").map_err(Into::into))
        .await
        .expect("write local change");
    let local_inventory = inventory(&document.log_records().expect("read sync log"), &testnet)
        .expect("inventory local change");
    let local_blob_id = *local_inventory.blobs.keys().next().expect("one local blob");
    drop(document);

    let document = Document::open(&name, actor)
        .await
        .expect("reload before set comparison");
    let before_inventory = inventory(
        &document.log_records().expect("read reloaded sync log"),
        &testnet,
    )
    .expect("build reloaded inventory");
    let mut before_server = ServerState::new(ConfiguredServer {
        id: server,
        url: "https://sync.example".to_owned(),
    });
    before_server.record_success(BTreeMap::new(), 1, Instant::now());
    let before_skip = configured_summary(
        &before_inventory,
        &[before_server],
        &before_inventory.blobs.keys().copied().collect(),
        &BTreeMap::new(),
        &BTreeSet::new(),
        Instant::now(),
    )
    .expect("summarize pending change");
    assert_eq!(before_skip.rows[0].replicas.missing_targets, 1);
    let skipped_blob_id = blob_id(&other_network);
    let listed = BTreeMap::from([(
        server,
        BTreeMap::from([
            (
                local_blob_id,
                ListedBlob {
                    blob_id: local_blob_id,
                    created_at_ms: before_skip.rows[0].created_at_ms,
                    size_bytes: before_skip.rows[0].encrypted_size_bytes,
                },
            ),
            (
                skipped_blob_id,
                ListedBlob {
                    blob_id: skipped_blob_id,
                    created_at_ms: before_skip.rows[0].created_at_ms + 1,
                    size_bytes: u64::try_from(other_network.len()).expect("test blob size"),
                },
            ),
        ]),
    )]);
    let reloaded = inventory(
        &document.log_records().expect("read reloaded inventory"),
        &testnet,
    )
    .expect("inventory reloaded change");
    assert!(pending_uploads(server, &listed, &reloaded)
        .expect("upload difference")
        .is_empty());
    if decrypt(&testnet, &other_network).is_err() {
        document
            .skip(skipped_blob_id)
            .await
            .expect("record other-network skip");
        document
            .skip(skipped_blob_id)
            .await
            .expect("repeat other-network skip idempotently");
    }
    let skipped_inventory = inventory(&document.log_records().expect("read skipped log"), &testnet)
        .expect("build skipped inventory");
    let mut after_server = ServerState::new(ConfiguredServer {
        id: server,
        url: "https://sync.example".to_owned(),
    });
    after_server.record_success(listed[&server].clone(), 2, Instant::now());
    let after_skip = configured_summary(
        &skipped_inventory,
        &[after_server],
        &skipped_inventory.blobs.keys().copied().collect(),
        &BTreeMap::new(),
        &BTreeSet::new(),
        Instant::now(),
    )
    .expect("summarize skipped change");
    let rows = after_skip
        .rows
        .iter()
        .map(|row| (row.blob_id.as_str(), row))
        .collect::<BTreeMap<_, _>>();
    assert_eq!(
        rows[format_blob_id(&local_blob_id).as_str()]
            .replicas
            .confirmed_targets,
        1
    );
    assert!(matches!(
        &rows[format_blob_id(&skipped_blob_id).as_str()].local,
        SyncLocalState::Skipped
    ));
}
