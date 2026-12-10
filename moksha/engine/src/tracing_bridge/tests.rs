use super::{layer_with_sink, log_filter, swap_span, LogBuffer};
use std::sync::{Arc, Mutex};
use tracing::Level;
use tracing_subscriber::layer::SubscriberExt;
use uuid::Uuid;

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

#[wasm_bindgen_test::wasm_bindgen_test]
fn a_record_inside_the_swap_span_names_the_swap() {
    let lines = Arc::new(Mutex::new(Vec::new()));
    let written = Arc::clone(&lines);
    let subscriber = tracing_subscriber::registry().with(layer_with_sink(move |event| {
        written
            .lock()
            .expect("the captured lines are never poisoned")
            .push(event.buffer);
    }));

    let swap_id = Uuid::new_v4();
    tracing::subscriber::with_default(subscriber, || {
        let span = swap_span(swap_id);
        let _guard = span.enter();
        tracing::info!(
            target: "bitcoin_wallet::primitives",
            "Waiting for Bitcoin transaction finality"
        );
    });

    let lines = lines.lock().expect("the captured lines are never poisoned");
    let [line] = lines.as_slice() else {
        panic!("expected exactly one record, got {lines:?}");
    };
    assert!(
        line.contains(&swap_id.to_string()),
        "the record does not name the swap: {line}"
    );
}
