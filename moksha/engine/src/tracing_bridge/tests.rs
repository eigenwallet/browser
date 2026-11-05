use super::log_filter;
use tracing::Level;

fn enabled(target: &str, level: Level) -> bool {
    log_filter().would_enable(target, &level)
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn wallet_logs_reach_the_page_at_trace() {
    assert!(enabled("monero_wallet_ng", Level::TRACE));
    assert!(enabled("monero_wallet_ng", Level::WARN));
    assert!(enabled("bitcoin_wallet::wallet", Level::TRACE));
    assert!(enabled("bitcoin_wallet", Level::DEBUG));
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn the_noisy_targets_are_still_quiet() {
    assert!(!enabled("libp2p_swarm", Level::DEBUG));
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn swap_setup_logs_reach_the_page_at_trace() {
    assert!(enabled("swap_bob::event_loop", Level::TRACE));
    assert!(enabled(
        "swap_p2p::protocols::swap_setup::bob",
        Level::TRACE
    ));
    assert!(!enabled("swap_p2p::protocols::redial", Level::TRACE));
    assert!(enabled("swap_core::bitcoin::lock", Level::DEBUG));
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn the_swap_crates_still_report_at_debug() {
    for target in ["swap_bob", "swap_p2p", "swap_machine", "moksha_engine"] {
        assert!(enabled(target, Level::DEBUG), "{target} lost its DEBUG");
    }
}
