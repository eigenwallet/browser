#[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
compile_error!("moksha-store only supports wasm32-unknown-unknown");

#[cfg(test)]
wasm_bindgen_test::wasm_bindgen_test_configure!(run_in_dedicated_worker);

pub mod cache;
pub mod document;
pub mod extension_storage;
pub mod log;
