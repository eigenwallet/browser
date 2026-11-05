use std::time::Duration;
use wasm_bindgen::JsCast;
use wasm_bindgen_test::wasm_bindgen_test;

#[wasm_bindgen_test]
async fn timer_clock_entropy_worker_and_memory_smoke() {
    let before = web_time::Instant::now();
    futures_timer::Delay::new(Duration::from_millis(1)).await;
    let after = web_time::Instant::now();
    assert!(after >= before);

    let mut entropy = [0_u8; 32];
    getrandom::fill(&mut entropy).expect("WebCrypto entropy should be available");

    js_sys::global()
        .dyn_into::<web_sys::DedicatedWorkerGlobalScope>()
        .expect("the tests should run in a dedicated worker");
    let memory = crate::channel::memory_usage();
    assert!(
        memory.bytes > 0,
        "the Wasm instance should own linear memory"
    );
    crate::channel::WorkerEmitter::try_emit(&crate::channel::EngineEvent::MemoryUsage(memory))
        .expect("post an engine event to the browser harness");
}
