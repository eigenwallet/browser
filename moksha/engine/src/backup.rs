use anyhow::{Context, Result};
use automerge::{AutoCommit, Change, ChangeHash};
use bip39::Mnemonic;
use bitcoin::Network;
use moksha_protocol::RestoreJournalStatus;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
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
    let (_journal, bytes) = moksha_store::log::File::open(JOURNAL).await?;
    anyhow::ensure!(
        bytes.is_empty(),
        "Finish the pending restore before exporting"
    );
    let mnemonic = crate::seeds::open(network, fingerprint).await?;
    let actor = crate::seeds::actor_id().await?;
    let document = crate::storage::open_wallet_document(network, fingerprint, actor).await?;
    let (changes, heads) = document.read(|document| Ok(applied_history(document)))?;
    let backup = WalletBackup {
        mnemonic,
        metadata: Metadata { network, heads },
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

fn applied_history(document: &AutoCommit) -> (Vec<Change>, Vec<ChangeHash>) {
    let mut document = document.clone();
    (document.get_changes(&[]), document.get_heads())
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
    moksha_swap_db::validate_backup_document(&document)?;
    Ok(())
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
    crate::open_wallet::ensure_not_initialized()?;
    let (journal, bytes) = moksha_store::log::File::open(JOURNAL).await?;
    recover(&journal, &bytes).await?;
    let backup = decode_for_network(archive, network)?;
    let fingerprint = crate::open_wallet::fingerprint(&backup.mnemonic);
    let actor = crate::seeds::actor_id().await?;
    let document = crate::storage::open_wallet_document(network, &fingerprint, actor).await?;
    validate_merge(&document, &backup.changes)?;
    commit(&journal, archive).await?;
    apply(&journal, &document, &backup).await?;
    Ok(backup.mnemonic)
}

pub(crate) async fn recover_interrupted_restore() -> Result<()> {
    let (journal, bytes) = moksha_store::log::File::open(JOURNAL).await?;
    recover(&journal, &bytes)
        .await
        .context("Could not finish the interrupted wallet restore")
}

async fn recover(journal: &moksha_store::log::File, bytes: &[u8]) -> Result<()> {
    if bytes.is_empty() {
        return Ok(());
    }
    crate::open_wallet::ensure_not_initialized()?;
    let Some(archive) = committed_archive(bytes)? else {
        journal.write(&[]).await?;
        return Ok(());
    };
    let backup = decode_and_validate_zip(archive)?;
    let fingerprint = crate::open_wallet::fingerprint(&backup.mnemonic);
    let actor = crate::seeds::actor_id().await?;
    let document =
        crate::storage::open_wallet_document(backup.metadata.network, &fingerprint, actor).await?;
    validate_merge(&document, &backup.changes)?;
    apply(journal, &document, &backup).await
}

pub(crate) async fn journal_status() -> Result<RestoreJournalStatus> {
    let (_journal, bytes) = moksha_store::log::File::open(JOURNAL)
        .await
        .context("Could not open the restore journal")?;
    if bytes.is_empty() {
        return Ok(RestoreJournalStatus::Empty);
    }
    let length = u64::try_from(bytes.len())?;
    let committed = committed_archive(&bytes)
        .context("The restore journal is invalid")?
        .is_some();
    if !committed {
        return Ok(RestoreJournalStatus::Staged { bytes: length });
    }
    Ok(RestoreJournalStatus::Committed { bytes: length })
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

async fn commit(journal: &moksha_store::log::File, archive: &[u8]) -> Result<()> {
    let mut staged = Vec::new();
    staged.extend_from_slice(&(archive.len() as u64).to_le_bytes());
    staged.extend_from_slice(&Sha256::digest(archive));
    staged.extend_from_slice(archive);
    journal.write(&staged).await?;
    staged.extend_from_slice(COMMITTED);
    journal.write(&staged).await?;
    Ok(())
}

async fn apply(
    journal: &moksha_store::log::File,
    document: &moksha_store::document::Document,
    backup: &WalletBackup,
) -> Result<()> {
    receive_missing_changes(document, &backup.changes).await?;
    crate::seeds::remember(backup.metadata.network, &backup.mnemonic).await?;
    journal.write(&[]).await?;
    Ok(())
}

fn validate_merge(document: &moksha_store::document::Document, changes: &[Change]) -> Result<()> {
    document.read(|document| {
        let mut merged = document.clone();
        merged
            .apply_changes(changes.iter().cloned())
            .context("Could not merge backup changes")?;
        anyhow::ensure!(
            merged.get_missing_deps(&[]).is_empty(),
            "The merged backup has missing changes"
        );
        moksha_swap_db::validate_backup_document(&merged)?;
        Ok(())
    })?;
    Ok(())
}

async fn receive_missing_changes(
    document: &moksha_store::document::Document,
    changes: &[Change],
) -> Result<()> {
    let mut stored = std::collections::HashSet::new();
    for record in document.log_records()? {
        if let moksha_store::log::Record::Change(change) = record.record {
            stored.insert(Change::from_bytes(change.bytes)?.hash());
        }
    }
    let missing: Vec<_> = changes
        .iter()
        .filter(|change| stored.insert(change.hash()))
        .map(|change| change.raw_bytes().to_vec())
        .collect();
    if missing.is_empty() {
        return Ok(());
    }
    document.receive_all_durable(missing).await?;
    crate::apollo::wake();
    Ok(())
}

#[cfg(test)]
mod tests;
