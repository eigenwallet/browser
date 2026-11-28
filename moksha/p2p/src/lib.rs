#[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
compile_error!("moksha-p2p only supports wasm32-unknown-unknown");

use getrandom as _;

#[cfg(test)]
wasm_bindgen_test::wasm_bindgen_test_configure!(run_in_dedicated_worker);

pub mod captcha;
pub mod http_quote;
mod identity;
pub mod transport;

pub use identity::network_identity;
