use super::*;
use automerge::{transaction::Transactable, ActorId, ReadDoc, ROOT};
use wasm_bindgen::JsCast;
use wasm_bindgen_test::wasm_bindgen_test;

#[wasm_bindgen_test]
fn filenames_include_patch_count_and_only_label_non_mainnet_backups() {
    for (network, expected) in [
        (Network::Bitcoin, "eigenwallet-2026-09-22_12-00Z-r37.zip"),
        (
            Network::Testnet,
            "eigenwallet-testnet-2026-09-22_12-00Z-r37.zip",
        ),
        (
            Network::Regtest,
            "eigenwallet-regtest-2026-09-22_12-00Z-r37.zip",
        ),
    ] {
        assert_eq!(
            export_filename(network, "2026-09-22T12:00:59.000Z", 37).unwrap(),
            expected
        );
    }
    assert!(export_filename(Network::Signet, "2026-09-22T12:00:59.000Z", 37).is_err());
    assert!(export_filename(Network::Bitcoin, "", 37).is_err());
    assert_eq!(
        export_filename(Network::Bitcoin, "2026-09-22T12:00:00.000Z", 0).unwrap(),
        "eigenwallet-2026-09-22_12-00Z-r0.zip"
    );
}

fn address_key(port: u16) -> String {
    let peer_id =
        libp2p::PeerId::from_bytes(&[0x12, 0x20].into_iter().chain([3; 32]).collect::<Vec<_>>())
            .unwrap();
    format!(r#"{{"peer_address":{{"peer_id":"{peer_id}","address":"/ip4/127.0.0.1/tcp/{port}"}}}}"#)
}

fn backup() -> WalletBackup {
    let mut document = AutoCommit::new().with_actor(ActorId::from([123; 16]));
    for port in [9001, 9002] {
        document.put(ROOT, address_key(port), true).unwrap();
        document.commit();
    }
    WalletBackup {
        mnemonic: Mnemonic::from_entropy(uuid::Uuid::new_v4().as_bytes()).unwrap(),
        metadata: Metadata {
            network: Network::Regtest,
            heads: document.get_heads(),
        },
        changes: document.get_changes(&[]),
    }
}

#[wasm_bindgen_test]
fn zip_round_trip_preserves_plaintext_seed_and_raw_history() {
    let original = backup();
    let archive = encode_zip(&original).unwrap();
    let restored = decode_and_validate_zip(&archive).unwrap();
    assert_eq!(original.mnemonic, restored.mnemonic);
    assert_eq!(original.metadata.network, restored.metadata.network);
    assert_eq!(original.metadata.heads, restored.metadata.heads);
    assert_eq!(
        original
            .changes
            .iter()
            .map(Change::raw_bytes)
            .collect::<Vec<_>>(),
        restored
            .changes
            .iter()
            .map(Change::raw_bytes)
            .collect::<Vec<_>>()
    );
    let mut zip = zip::ZipArchive::new(Cursor::new(archive)).unwrap();
    assert_eq!(zip.len(), original.changes.len() + 2);
    for (index, change) in original.changes.iter().enumerate() {
        let mut bytes = Vec::new();
        zip.by_name(&format!("patches/{}.bin", index + 1))
            .unwrap()
            .read_to_end(&mut bytes)
            .unwrap();
        assert_eq!(&bytes, change.raw_bytes());
    }
    let mut seed = String::new();
    zip.by_name("seed.txt")
        .unwrap()
        .read_to_string(&mut seed)
        .unwrap();
    assert_eq!(seed, original.mnemonic.to_string());
}

#[wasm_bindgen_test]
fn patches_restore_in_any_dependency_or_zip_entry_order() {
    let mut out_of_order = backup();
    let mut other = AutoCommit::new().with_actor(ActorId::from([124; 16]));
    other.put(ROOT, address_key(9003), true).unwrap();
    let other_changes = other.get_changes(&[]);
    assert_eq!(out_of_order.changes[0].seq(), other_changes[0].seq());
    out_of_order.changes.extend(other_changes);
    out_of_order.changes.reverse();
    let mut document = AutoCommit::new();
    document
        .apply_changes(out_of_order.changes.clone())
        .unwrap();
    out_of_order.metadata.heads = document.get_heads();
    let out_of_order_archive = encode_zip(&out_of_order).unwrap();

    let reversed = backup();
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default();
    for (index, change) in reversed.changes.iter().enumerate().rev() {
        zip.start_file(format!("patches/{}.bin", index + 1), options)
            .unwrap();
        zip.write_all(change.raw_bytes()).unwrap();
    }
    zip.start_file("metadata.json", options).unwrap();
    zip.write_all(&serde_json::to_vec(&reversed.metadata).unwrap())
        .unwrap();
    zip.start_file("seed.txt", options).unwrap();
    zip.write_all(reversed.mnemonic.to_string().as_bytes())
        .unwrap();
    let reversed_archive = zip.finish().unwrap().into_inner();

    let cases = [
        ("dependents first", out_of_order_archive, out_of_order),
        ("reversed zip entries", reversed_archive, reversed),
    ];
    for (case, archive, original) in cases {
        let restored = decode_and_validate_zip(&archive).unwrap();
        assert_eq!(restored.changes, original.changes, "{case}");
        assert_eq!(restored.metadata.heads, original.metadata.heads, "{case}");
    }
}

#[wasm_bindgen_test]
fn missing_history_and_invalid_state_are_rejected() {
    let mut missing_parent = backup();
    missing_parent.changes.remove(0);
    assert!(decode_and_validate_zip(&encode_zip(&missing_parent).unwrap()).is_err());
    let mut missing_head = backup();
    missing_head.changes.pop();
    assert!(decode_and_validate_zip(&encode_zip(&missing_head).unwrap()).is_err());
    let mut invalid = backup();
    let mut document = AutoCommit::new();
    document.put(ROOT, "not a swap key", "invalid").unwrap();
    invalid.metadata.heads = document.get_heads();
    invalid.changes = document.get_changes(&[]);
    assert!(decode_and_validate_zip(&encode_zip(&invalid).unwrap()).is_err());
    assert!(decode_and_validate_zip(b"not a ZIP").is_err());
}

#[wasm_bindgen_test]
fn archive_entry_names_are_checked_without_extracting_files() {
    let original = backup();
    for name in [
        "../seed.txt",
        "patches/wrong-hash.bin",
        "patches/0.bin",
        "patches/4.bin",
        "patches/03.bin",
        "seed.txX",
    ] {
        let bytes = encode_zip(&original).unwrap();
        let mut zip = zip::ZipWriter::new_append(Cursor::new(bytes)).unwrap();
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(original.changes[0].raw_bytes()).unwrap();
        let mut archive = zip.finish().unwrap().into_inner();
        if name == "seed.txX" {
            for offset in 0..archive.len() - name.len() {
                if &archive[offset..offset + name.len()] == name.as_bytes() {
                    archive[offset..offset + name.len()].copy_from_slice(b"seed.txt");
                }
            }
        }
        assert!(decode_and_validate_zip(&archive).is_err());
    }
}

#[wasm_bindgen_test]
fn journal_staging_is_distinguished_from_committed_corruption() {
    let archive = encode_zip(&backup()).unwrap();
    let mut bytes = Vec::new();
    bytes.extend_from_slice(&(archive.len() as u64).to_le_bytes());
    bytes.extend_from_slice(&Sha256::digest(&archive));
    bytes.extend_from_slice(&archive);
    bytes.extend_from_slice(COMMITTED);
    for end in [0, 7, 39, 40, bytes.len() - 8, bytes.len() - 1] {
        assert!(committed_archive(&bytes[..end]).unwrap().is_none());
    }
    assert_eq!(committed_archive(&bytes).unwrap().unwrap(), archive);
    bytes[40] ^= 1;
    assert!(committed_archive(&bytes).is_err());
    bytes[0] ^= 0x80;
    assert!(committed_archive(&bytes).is_err());
}

#[wasm_bindgen_test]
fn a_change_without_its_dependency_stays_out_of_the_applied_history() {
    let source = backup();
    let mut received = AutoCommit::new();
    received.apply_changes([source.changes[1].clone()]).unwrap();
    assert!(applied_history(&received).0.is_empty());

    received.apply_changes([source.changes[0].clone()]).unwrap();
    let (changes, heads) = applied_history(&received);
    assert_eq!(changes.len(), 2);
    assert_eq!(heads, source.metadata.heads);
}

#[wasm_bindgen_test]
fn archives_cross_the_worker_boundary_as_bytes() {
    let event = moksha_protocol::EngineEvent::WalletBackup(moksha_protocol::WalletBackupExport {
        query_id: "query".into(),
        filename: "backup.zip".into(),
        archive: vec![80, 75],
    });
    let event = serde_wasm_bindgen::to_value(&event).unwrap();
    let event = js_sys::Reflect::get(&event, &"event".into()).unwrap();
    let archive = js_sys::Reflect::get(&event, &"archive".into()).unwrap();
    assert!(archive.is_instance_of::<js_sys::Uint8Array>());

    let content = js_sys::Object::new();
    js_sys::Reflect::set(&content, &"archive".into(), &archive).unwrap();
    let choice = js_sys::Object::new();
    js_sys::Reflect::set(&choice, &"type".into(), &"Backup".into()).unwrap();
    js_sys::Reflect::set(&choice, &"content".into(), &content).unwrap();
    let choice = serde_wasm_bindgen::from_value(choice.into()).unwrap();
    assert!(matches!(
        choice,
        moksha_protocol::WalletSetupChoice::Backup { archive } if archive == [80, 75]
    ));
}

mod browser_tests {
    use super::*;

    #[wasm_bindgen_test]
    async fn restore_merges_idempotently_and_recovers_every_commit_boundary() {
        moksha_test_storage::install();
        let original = backup();
        let archive = encode_zip(&original).unwrap();
        let fingerprint = crate::open_wallet::fingerprint(&original.mnemonic);
        let network = original.metadata.network;
        let actor = crate::seeds::actor_id().await.unwrap();
        assert_ne!(actor, original.changes[0].actor_id().clone());
        assert!(restore_before_wallet_open(&archive, Network::Bitcoin)
            .await
            .is_err());
        assert!(crate::seeds::open(network, &fingerprint).await.is_err());

        let document = crate::storage::open_wallet_document(network, &fingerprint, actor.clone())
            .await
            .unwrap();
        document
            .change_best_effort(|doc| {
                doc.put(ROOT, address_key(9003), true)?;
                Ok(())
            })
            .await
            .unwrap();
        crate::seeds::remember(network, &original.mnemonic)
            .await
            .unwrap();
        drop(document);
        for _ in 0..2 {
            assert_eq!(
                restore_before_wallet_open(&archive, network).await.unwrap(),
                original.mnemonic
            );
        }
        let (filename, exported) = export_zip(network, &fingerprint).await.unwrap();
        assert!(filename.ends_with("-r3.zip"));
        let merged = decode_and_validate_zip(&exported).unwrap();
        assert_eq!(merged.changes.len(), 3);
        let document = crate::storage::open_wallet_document(network, &fingerprint, actor.clone())
            .await
            .unwrap();
        assert_eq!(document.actor().unwrap(), actor);
        assert_eq!(document.log_records().unwrap().len(), 3);
        document
            .read(|doc| {
                assert!(doc.get(ROOT, address_key(9003))?.is_some());
                Ok(())
            })
            .unwrap();
        document
            .change_best_effort(|doc| {
                doc.put(ROOT, address_key(9004), true)?;
                Ok(())
            })
            .await
            .unwrap();
        drop(document);
        let (filename, exported) = export_zip(network, &fingerprint).await.unwrap();
        assert!(filename.ends_with("-r4.zip"));
        let latest = decode_and_validate_zip(&exported).unwrap();
        assert_eq!(latest.changes.len(), 4);
        assert_ne!(latest.metadata.heads, merged.metadata.heads);
        assert_eq!(
            crate::seeds::list(network)
                .await
                .unwrap()
                .iter()
                .filter(|wallet| wallet.id == fingerprint)
                .count(),
            1
        );

        for cut in 0..=3 {
            let original = backup();
            let archive = encode_zip(&original).unwrap();
            let fingerprint = crate::open_wallet::fingerprint(&original.mnemonic);
            let (journal, _) = moksha_store::log::File::open(JOURNAL).await.unwrap();
            commit(&journal, &archive).await.unwrap();
            let document =
                crate::storage::open_wallet_document(network, &fingerprint, actor.clone())
                    .await
                    .unwrap();
            receive_missing_changes(&document, &original.changes[..cut.min(2)])
                .await
                .unwrap();
            if cut == 3 {
                crate::seeds::remember(network, &original.mnemonic)
                    .await
                    .unwrap();
            }
            drop(document);
            drop(journal);
            recover_interrupted_restore().await.unwrap();
            recover_interrupted_restore().await.unwrap();
            assert_eq!(
                crate::seeds::open(network, &fingerprint).await.unwrap(),
                original.mnemonic
            );
            let document =
                crate::storage::open_wallet_document(network, &fingerprint, actor.clone())
                    .await
                    .unwrap();
            assert_eq!(document.log_records().unwrap().len(), 2);
            validate_merge(&document, &[]).unwrap();
            drop(document);
            let (_journal, bytes) = moksha_store::log::File::open(JOURNAL).await.unwrap();
            assert!(bytes.is_empty());
        }

        let (journal, _) = moksha_store::log::File::open(JOURNAL).await.unwrap();
        journal.write(&[1, 2, 3]).await.unwrap();
        drop(journal);
        recover_interrupted_restore().await.unwrap();
        let (_journal, bytes) = moksha_store::log::File::open(JOURNAL).await.unwrap();
        assert!(bytes.is_empty());
    }
}
