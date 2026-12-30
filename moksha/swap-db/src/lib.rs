#[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
compile_error!("moksha-swap-db only supports wasm32-unknown-unknown");

use getrandom as _;

#[cfg(test)]
wasm_bindgen_test::wasm_bindgen_test_configure!(run_in_dedicated_worker);

mod database;
#[cfg(test)]
mod database_contract;
mod document_keys;
mod error;

pub use database::{
    auto_resume_enabled, is_resumable, storage_issues, validate_backup_document, AutomergeDatabase,
};
pub use error::SwapDbError;
