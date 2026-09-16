pub use alice::Alice;
pub use bob::Bob;
pub use sqlite::SqliteDatabase;

use crate::cli::api::tauri_bindings::TauriHandle;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Arc;
use swap_fs::ensure_directory_exists;

pub use swap_db::alice;
pub use swap_db::bob;
pub use swap_db::Swap;

mod sqlite;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Hash, PartialEq)]
pub enum AccessMode {
    ReadWrite,
    ReadOnly,
}

pub async fn open_db(
    sqlite_path: impl AsRef<Path>,
    access_mode: AccessMode,
    tauri_handle: impl Into<Option<TauriHandle>>,
) -> Result<Arc<SqliteDatabase>> {
    if sqlite_path.as_ref().exists() {
        tracing::debug!("Using existing sqlite database.");

        let sqlite = SqliteDatabase::open(sqlite_path, access_mode)
            .await?
            .with_tauri_handle(tauri_handle.into());

        Ok(Arc::new(sqlite))
    } else {
        tracing::debug!("Creating and using new sqlite database.");

        ensure_directory_exists(sqlite_path.as_ref())?;
        tokio::fs::File::create(&sqlite_path).await?;
        let sqlite = SqliteDatabase::open(sqlite_path, access_mode)
            .await?
            .with_tauri_handle(tauri_handle.into());

        Ok(Arc::new(sqlite))
    }
}
