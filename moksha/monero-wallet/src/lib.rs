#[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
compile_error!("moksha-monero-wallet only supports wasm32-unknown-unknown");

use getrandom as _;

#[cfg(test)]
wasm_bindgen_test::wasm_bindgen_test_configure!(run_in_dedicated_worker);

mod monero_rpc;
mod monero_wallet;

pub use monero_rpc::FetchTransport;
pub use monero_wallet::BrowserMoneroWallet;
