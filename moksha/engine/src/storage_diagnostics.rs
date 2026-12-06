use anyhow::{Context, Result};
use moksha_protocol::{DocumentDiagnostics, DocumentRole, StorageDiagnostics};
use moksha_store::document::DocumentStats;

pub(crate) async fn collect() -> Result<StorageDiagnostics> {
    let seeds = crate::seeds::diagnostics()
        .await
        .context("Could not read the seed document")?;
    let restore_journal = crate::backup::journal_status().await?;
    if !crate::open_wallet::is_open()? {
        return Ok(StorageDiagnostics {
            documents: vec![seeds],
            restore_journal,
            swap_issues: Vec::new(),
        });
    }

    let file = crate::storage::active_wallet_file()?;
    let document = crate::storage::active_wallet()?;
    let stats = document
        .diagnostics()
        .await
        .with_context(|| format!("Could not read the swap document {file}"))?;
    let swap_issues = moksha_swap_db::storage_issues(&document)
        .context("Could not scan the swap document for issues")?;
    Ok(StorageDiagnostics {
        documents: vec![seeds, document_diagnostics(DocumentRole::Swaps, file, stats)],
        restore_journal,
        swap_issues,
    })
}

pub(crate) fn document_diagnostics(
    role: DocumentRole,
    file: String,
    stats: DocumentStats,
) -> DocumentDiagnostics {
    let DocumentStats {
        bytes,
        durable,
        unflushed_bytes,
        last_flush_error,
        records,
        changes,
        ours_changes,
        skipped_blobs,
        heads,
        missing_deps,
    } = stats;
    DocumentDiagnostics {
        role,
        file,
        bytes,
        durable,
        unflushed_bytes,
        last_flush_error,
        records,
        changes,
        ours_changes,
        skipped_blobs,
        heads,
        missing_deps,
    }
}
