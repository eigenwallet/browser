#[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
compile_error!("moksha-swap-db only supports wasm32-unknown-unknown");

use getrandom as _;

#[cfg(test)]
wasm_bindgen_test::wasm_bindgen_test_configure!(run_in_dedicated_worker);

mod database;
#[cfg(test)]
mod database_contract;
mod document_keys;

pub use database::{validate_backup_document, AutomergeDatabase};
