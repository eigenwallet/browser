#[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
compile_error!("moksha-time only supports wasm32-unknown-unknown");

pub mod deadline;

pub fn now_secs() -> u64 {
    (js_sys::Date::now() / 1000.0) as u64
}

pub fn now_micros() -> i64 {
    (js_sys::Date::now() * 1_000.0) as i64
}
