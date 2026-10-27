use anyhow::{Context, Result};
use automerge::{AutoCommit, Change, ChangeHash};
use bdk_wallet::bitcoin::Network;
use bip39::Mnemonic;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    io::{Cursor, Read, Write},
};

const JOURNAL: &str = "eigenwallet-restore-journal";
const COMMITTED: &[u8; 8] = b"RESTORED";

struct WalletBackup {
    mnemonic: Mnemonic,
    metadata: Metadata,
    changes: Vec<Change>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Metadata {
    network: Network,
    heads: Vec<ChangeHash>,
}

fn export_filename(network: Network, timestamp: &str, patch_count: usize) -> Result<String> {
    let suffix = if network == Network::Bitcoin {
        String::new()
    } else {
        format!("-{}", crate::storage::network_name(network)?)
    };
    let minute = timestamp
        .get(..16)
        .context("Invalid backup date")?
        .replace('T', "_")
        .replace(':', "-");
    Ok(format!("eigenwallet{suffix}-{minute}Z-r{patch_count}.zip"))
}

pub(crate) async fn export_zip(network: Network, fingerprint: &str) -> Result<(String, Vec<u8>)> {
    let journal = crate::log::File::open(JOURNAL).await?;
    anyhow::ensure!(
        journal.read_all()?.is_empty(),
        "Finish the pending restore before exporting"
    );
    let mnemonic = crate::seeds::open(network, fingerprint).await?;
    let actor = crate::seeds::actor_id().await?;
    let document = crate::storage::open_wallet_document(network, fingerprint, actor).await?;
    let mut seen = HashSet::new();
    let mut changes = Vec::new();
    for record in document.log_records()? {
        if let crate::log::Record::Change(change) = record.record {
            let change = Change::from_bytes(change.bytes)?;
            if seen.insert(change.hash()) {
                changes.push(change);
            }
        }
    }
    let mut snapshot = AutoCommit::new();
    snapshot.apply_changes(changes.iter().cloned())?;
    let backup = WalletBackup {
        mnemonic,
        metadata: Metadata {
            network,
            heads: snapshot.get_heads(),
        },
        changes,
    };
    validate(&backup)?;
    let timestamp = js_sys::Date::new_0()
        .to_iso_string()
        .as_string()
        .context("Could not format backup date")?;
    let filename = export_filename(network, &timestamp, backup.changes.len())?;
    Ok((filename, encode_zip(&backup)?))
}

fn encode_zip(backup: &WalletBackup) -> Result<Vec<u8>> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Stored)
        .large_file(true);
    zip.start_file("seed.txt", options)?;
    zip.write_all(backup.mnemonic.to_string().as_bytes())?;
    zip.start_file("metadata.json", options)?;
    zip.write_all(&serde_json::to_vec(&backup.metadata)?)?;
    for (index, change) in backup.changes.iter().enumerate() {
        zip.start_file(format!("patches/{}.bin", index + 1), options)?;
        zip.write_all(change.raw_bytes())?;
    }
    Ok(zip.finish()?.into_inner())
}

fn decode_and_validate_zip(archive: &[u8]) -> Result<WalletBackup> {
    let mut zip =
        zip::ZipArchive::new(Cursor::new(archive)).context("Could not read backup ZIP")?;
    let mut mnemonic = None;
    let mut metadata = None;
    let mut changes = BTreeMap::new();
    for index in 0..zip.len() {
        let mut entry = zip.by_index(index)?;
        let name = entry.name().to_owned();
        let mut bytes = Vec::new();
        entry
            .read_to_end(&mut bytes)
            .context("Could not read backup entry")?;
        match name.as_str() {
            "seed.txt" => {
                mnemonic = Some(
                    Mnemonic::parse(std::str::from_utf8(&bytes)?)
                        .context("Invalid backup seed phrase")?,
                )
            }
            "metadata.json" => {
                metadata = Some(serde_json::from_slice(&bytes).context("Invalid backup metadata")?)
            }
            _ => {
                let number: usize = name
                    .strip_prefix("patches/")
                    .and_then(|name| name.strip_suffix(".bin"))
                    .context("Unexpected backup entry")?
                    .parse()
                    .context("Invalid backup patch number")?;
                anyhow::ensure!(
                    name == format!("patches/{number}.bin"),
                    "Invalid backup patch name"
                );
                let change = Change::from_bytes(bytes).context("Invalid backup patch")?;
                anyhow::ensure!(
                    changes.insert(number, change).is_none(),
                    "Duplicate backup patch number"
                );
            }
        }
    }
    let backup = WalletBackup {
        mnemonic: mnemonic.context("Backup has no seed phrase")?,
        metadata: metadata.context("Backup has no metadata")?,
        changes: changes
            .into_iter()
            .enumerate()
            .map(|(index, (number, change))| {
                anyhow::ensure!(
                    number == index + 1,
                    "Backup patch numbers must be consecutive"
                );
                Ok(change)
            })
            .collect::<Result<_>>()?,
    };
    validate(&backup)?;
    Ok(backup)
}

fn validate(backup: &WalletBackup) -> Result<()> {
    crate::storage::network_name(backup.metadata.network)?;
    let mut document = AutoCommit::new();
    document
        .apply_changes(backup.changes.iter().cloned())
        .context("Could not apply backup patches")?;
    anyhow::ensure!(
        document.get_missing_deps(&[]).is_empty(),
        "Backup is missing patch dependencies"
    );
    let mut heads = backup.metadata.heads.clone();
    heads.sort();
    let mut actual = document.get_heads();
    actual.sort();
    anyhow::ensure!(
        actual == heads,
        "Backup is incomplete: document heads do not match"
    );
    crate::database::validate_backup_document(&document)
}

pub(crate) fn check_archive(archive: &[u8], network: Network) -> Result<()> {
    decode_for_network(archive, network).map(drop)
}

fn decode_for_network(archive: &[u8], network: Network) -> Result<WalletBackup> {
    let backup = decode_and_validate_zip(archive)?;
    anyhow::ensure!(
        backup.metadata.network == network,
        "Backup belongs to a different Bitcoin network"
    );
    Ok(backup)
}

pub(crate) async fn restore_before_wallet_open(
    archive: &[u8],
    network: Network,
) -> Result<Mnemonic> {
    crate::wallet::ensure_not_initialized()?;
    let journal = crate::log::File::open(JOURNAL).await?;
    recover(&journal).await?;
    let backup = decode_for_network(archive, network)?;
    let fingerprint = crate::wallet::fingerprint(&backup.mnemonic);
    let actor = crate::seeds::actor_id().await?;
    let document = crate::storage::open_wallet_document(network, &fingerprint, actor).await?;
    document.validate_merge(&backup.changes)?;
    commit(&journal, archive).await?;
    apply(&journal, &document, &backup).await?;
    Ok(backup.mnemonic)
}

pub(crate) async fn recover_interrupted_restore() -> Result<()> {
    let journal = crate::log::File::open(JOURNAL).await?;
    recover(&journal)
        .await
        .context("Could not finish the interrupted wallet restore")
}

async fn recover(journal: &crate::log::File) -> Result<()> {
    let bytes = journal.read_all()?;
    if bytes.is_empty() {
        return Ok(());
    }
    crate::wallet::ensure_not_initialized()?;
    let Some(archive) = committed_archive(&bytes)? else {
        journal.truncate(0)?;
        return journal.flush().await;
    };
    let backup = decode_and_validate_zip(archive)?;
    let fingerprint = crate::wallet::fingerprint(&backup.mnemonic);
    let actor = crate::seeds::actor_id().await?;
    let document =
        crate::storage::open_wallet_document(backup.metadata.network, &fingerprint, actor).await?;
    document.validate_merge(&backup.changes)?;
    apply(journal, &document, &backup).await
}

fn committed_archive(bytes: &[u8]) -> Result<Option<&[u8]>> {
    if bytes.len() < 40 {
        return Ok(None);
    }
    let length = u64::from_le_bytes(bytes[..8].try_into()?);
    let expected = length
        .checked_add(48)
        .context("Invalid restore journal length")?;
    if (bytes.len() as u64) < expected {
        anyhow::ensure!(
            !bytes.ends_with(COMMITTED),
            "Invalid committed restore journal length"
        );
        return Ok(None);
    }
    anyhow::ensure!(
        bytes.len() as u64 == expected,
        "Invalid restore journal length"
    );
    let end = bytes.len() - COMMITTED.len();
    anyhow::ensure!(
        &bytes[end..] == COMMITTED,
        "Invalid restore journal commit marker"
    );
    let archive = &bytes[40..end];
    anyhow::ensure!(
        Sha256::digest(archive)[..] == bytes[8..40],
        "Restore journal checksum mismatch"
    );
    Ok(Some(archive))
}

async fn commit(journal: &crate::log::File, archive: &[u8]) -> Result<()> {
    let mut staged = Vec::new();
    staged.extend_from_slice(&(archive.len() as u64).to_le_bytes());
    staged.extend_from_slice(&Sha256::digest(archive));
    staged.extend_from_slice(archive);
    anyhow::ensure!(
        journal.append(0, &staged)? == staged.len(),
        "Incomplete restore journal write"
    );
    journal.flush().await?;
    anyhow::ensure!(
        journal.append(staged.len(), COMMITTED)? == COMMITTED.len(),
        "Incomplete restore commit write"
    );
    journal.flush().await
}

async fn apply(
    journal: &crate::log::File,
    document: &crate::document::Document,
    backup: &WalletBackup,
) -> Result<()> {
    document.receive_missing_changes(&backup.changes).await?;
    crate::seeds::remember(backup.metadata.network, &backup.mnemonic).await?;
    journal.truncate(0)?;
    journal.flush().await
}

#[cfg(test)]
mod tests {
    use super::*;
    use automerge::{transaction::Transactable, ActorId, ReadDoc, ROOT};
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
        crate::document_keys::SwapDocumentKey::PeerAddress {
            peer_id: libp2p::PeerId::from_bytes(
                &[0x12, 0x20].into_iter().chain([3; 32]).collect::<Vec<_>>(),
            )
            .unwrap(),
            address: format!("/ip4/127.0.0.1/tcp/{port}").parse().unwrap(),
        }
        .encode()
        .unwrap()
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
    fn patch_numbers_are_archive_local_and_dependencies_can_arrive_out_of_order() {
        let mut original = backup();
        let mut other = AutoCommit::new().with_actor(ActorId::from([124; 16]));
        other.put(ROOT, address_key(9003), true).unwrap();
        let other_changes = other.get_changes(&[]);
        assert_eq!(original.changes[0].seq(), other_changes[0].seq());
        original.changes.extend(other_changes);
        original.changes.reverse();
        let mut document = AutoCommit::new();
        document.apply_changes(original.changes.clone()).unwrap();
        original.metadata.heads = document.get_heads();
        let restored = decode_and_validate_zip(&encode_zip(&original).unwrap()).unwrap();
        assert_eq!(restored.changes.len(), 3);
        assert_eq!(restored.metadata.heads, original.metadata.heads);
    }

    #[wasm_bindgen_test]
    fn numbered_patches_can_appear_in_any_zip_entry_order() {
        let original = backup();
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default();
        for (index, change) in original.changes.iter().enumerate().rev() {
            zip.start_file(format!("patches/{}.bin", index + 1), options)
                .unwrap();
            zip.write_all(change.raw_bytes()).unwrap();
        }
        zip.start_file("metadata.json", options).unwrap();
        zip.write_all(&serde_json::to_vec(&original.metadata).unwrap())
            .unwrap();
        zip.start_file("seed.txt", options).unwrap();
        zip.write_all(original.mnemonic.to_string().as_bytes())
            .unwrap();
        let restored = decode_and_validate_zip(&zip.finish().unwrap().into_inner()).unwrap();
        assert_eq!(restored.changes, original.changes);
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
    fn archive_debug_output_is_redacted() {
        let export = crate::channel::WalletBackupExport {
            query_id: "q".into(),
            filename: "backup.zip".into(),
            archive: vec![42, 99],
        };
        let choice = crate::channel::WalletSetupChoice::Backup {
            archive: vec![42, 99],
        };
        for debug in [format!("{export:?}"), format!("{choice:?}")] {
            assert!(debug.contains("[REDACTED]"));
            assert!(!debug.contains("42"));
        }
    }

    mod browser_tests {
        use super::*;

        #[wasm_bindgen_test]
        #[ignore = "requires browser storage fixture"]
        async fn restore_merges_idempotently_and_recovers_every_commit_boundary() {
            let original = backup();
            let archive = encode_zip(&original).unwrap();
            let fingerprint = crate::wallet::fingerprint(&original.mnemonic);
            let network = original.metadata.network;
            let actor = crate::seeds::actor_id().await.unwrap();
            assert_ne!(actor, original.changes[0].actor_id().clone());
            assert!(restore_before_wallet_open(&archive, Network::Bitcoin)
                .await
                .is_err());
            assert!(crate::seeds::open(network, &fingerprint).await.is_err());

            let document =
                crate::storage::open_wallet_document(network, &fingerprint, actor.clone())
                    .await
                    .unwrap();
            document
                .change(|doc| {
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
            let document =
                crate::storage::open_wallet_document(network, &fingerprint, actor.clone())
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
                .change(|doc| {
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
                let fingerprint = crate::wallet::fingerprint(&original.mnemonic);
                let journal = crate::log::File::open(JOURNAL).await.unwrap();
                commit(&journal, &archive).await.unwrap();
                let document =
                    crate::storage::open_wallet_document(network, &fingerprint, actor.clone())
                        .await
                        .unwrap();
                document
                    .receive_missing_changes(&original.changes[..cut.min(2)])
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
                document.validate_merge(&[]).unwrap();
                drop(document);
                assert!(crate::log::File::open(JOURNAL)
                    .await
                    .unwrap()
                    .read_all()
                    .unwrap()
                    .is_empty());
            }

            let journal = crate::log::File::open(JOURNAL).await.unwrap();
            journal.append(0, &[1, 2, 3]).unwrap();
            journal.flush().await.unwrap();
            drop(journal);
            recover_interrupted_restore().await.unwrap();
            assert!(crate::log::File::open(JOURNAL)
                .await
                .unwrap()
                .read_all()
                .unwrap()
                .is_empty());
        }
    }
}
