#[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
compile_error!("moksha-engine only supports wasm32-unknown-unknown");

use getrandom_02 as _;

#[cfg(test)]
wasm_bindgen_test::wasm_bindgen_test_configure!(run_in_dedicated_worker);

mod apollo;
mod backup;
mod btc_wallet;
mod cache;
mod channel;
mod database;
#[cfg(test)]
mod database_contract;
mod deadline;
mod document;
mod document_keys;
mod engine;
mod esplora;
mod extension_storage;
mod http_quote;
mod log;
mod monero_rpc;
mod monero_wallet;
mod open_wallet;
mod seeds;
mod setup;
mod setup_error;
mod storage;
mod swap;
mod swap_drivers;
mod sync;
#[cfg(test)]
mod test_storage;
mod tracing_bridge;
mod transport;
mod wallet;
mod wallet_operations;

use channel::{CommandRequest, WorkerEmitter};
use wasm_bindgen::prelude::*;

pub use monero_rpc::DEFAULT_MAINNET_NODES;

#[wasm_bindgen]
pub fn start() -> Result<(), JsValue> {
    extension_storage::require_bridge()
        .map_err(|error| JsValue::from_str(&format!("{error:#}")))?;
    console_error_panic_hook::set_once();
    tracing_bridge::install(WorkerEmitter)
        .map_err(|e| JsValue::from_str(&format!("Could not install the log bridge: {e:#}")))?;

    engine::start(WorkerEmitter);

    Ok(())
}

const ENGINE_BUSY: &str = "EngineBusy";

#[wasm_bindgen]
pub fn send(request: JsValue) -> Result<(), JsValue> {
    let request: CommandRequest = serde_wasm_bindgen::from_value(request)
        .map_err(|e| JsValue::from_str(&format!("Not a valid command: {e}")))?;

    engine::submit(request).map_err(|error| {
        let value = js_sys::Error::new(&format!("{error:#}"));
        if error.is::<engine::Busy>() {
            value.set_name(ENGINE_BUSY);
        }
        value.into()
    })
}
