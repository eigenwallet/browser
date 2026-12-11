#[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
compile_error!("moksha-engine only supports wasm32-unknown-unknown");

#[cfg(test)]
wasm_bindgen_test::wasm_bindgen_test_configure!(run_in_dedicated_worker);

mod apollo;
mod backup;
mod channel;
mod document;
mod document_keys;
mod engine;
mod open_wallet;
mod seeds;
mod setup;
mod setup_error;
mod storage;
mod storage_diagnostics;
mod swap;
mod swap_drivers;
mod tracing_bridge;
mod wallet_operations;
mod withdraw;
mod withdrawals;

use channel::WorkerEmitter;
use moksha_protocol::CommandRequest;
use wasm_bindgen::prelude::wasm_bindgen;
use wasm_bindgen::JsValue;

#[wasm_bindgen]
pub fn start() -> Result<(), JsValue> {
    moksha_store::extension_storage::require_bridge()
        .map_err(|error| JsValue::from_str(&format!("{error:#}")))?;
    console_error_panic_hook::set_once();
    tracing_bridge::install_batched()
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
