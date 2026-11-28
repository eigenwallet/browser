#[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
compile_error!("moksha-sync only supports wasm32-unknown-unknown");

use getrandom as _;

#[cfg(test)]
wasm_bindgen_test::wasm_bindgen_test_configure!(run_in_dedicated_worker);

mod sync;

pub use sync::{build_wallet, SyncHandle, WalletSync};
