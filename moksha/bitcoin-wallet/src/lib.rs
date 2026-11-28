#[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
compile_error!("moksha-bitcoin-wallet only supports wasm32-unknown-unknown");

use getrandom as _;

#[cfg(test)]
wasm_bindgen_test::wasm_bindgen_test_configure!(run_in_dedicated_worker);

mod btc_wallet;
mod esplora;
mod wallet;

pub use btc_wallet::{
    clear_reserved, estimate_lock_amount, handle, swap_lock_fee, LockAmountEstimate, LockFundsError,
};
pub use wallet::BitcoinWallet;
