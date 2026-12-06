use super::{log_filter, LogBuffer};
use tracing::Level;

#[wasm_bindgen_test::wasm_bindgen_test]
fn each_target_reaches_the_page_at_its_level() {
    let cases = [
        ("monero_wallet_ng", Level::TRACE, true),
        ("monero_wallet_ng", Level::WARN, true),
        ("bitcoin_wallet::wallet", Level::TRACE, true),
        ("bitcoin_wallet", Level::DEBUG, true),
        ("libp2p_swarm", Level::DEBUG, false),
        ("swap_bob::event_loop", Level::TRACE, true),
        ("swap_p2p::protocols::swap_setup::bob", Level::TRACE, true),
        ("swap_p2p::protocols::redial", Level::TRACE, false),
        ("swap_core::bitcoin::lock", Level::DEBUG, true),
        ("swap_bob", Level::DEBUG, true),
        ("swap_p2p", Level::DEBUG, true),
        ("swap_machine", Level::DEBUG, true),
        ("moksha_engine", Level::DEBUG, true),
        ("moksha_bitcoin_wallet::btc_wallet", Level::DEBUG, true),
        ("moksha_p2p::transport", Level::DEBUG, true),
        ("moksha_store::document", Level::DEBUG, true),
        ("moksha_swap_db::database", Level::DEBUG, true),
        ("moksha_sync::sync", Level::DEBUG, true),
        ("moksha_esplora_balancer", Level::DEBUG, true),
        ("moksha_monero_balancer", Level::DEBUG, true),
    ];
    for (target, level, expected) in cases {
        assert_eq!(
            log_filter().would_enable(target, &level),
            expected,
            "{target} at {level}"
        );
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn log_buffer_splits_caps_and_drains() {
    let mut buffer = LogBuffer::new(3);
    assert!(!buffer.push_text("\n\n"));
    assert!(buffer.push_text("one\ntwo\n"));
    assert!(buffer.push_text("three\nfour\n"));
    assert_eq!(buffer.drain(), vec!["two", "three", "four"]);
    assert!(buffer.drain().is_empty());
}
