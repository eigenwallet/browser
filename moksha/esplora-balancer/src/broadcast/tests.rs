use super::*;

#[wasm_bindgen_test::wasm_bindgen_test]
fn only_a_refusal_for_a_known_transaction_is_already_broadcast() {
    for (status, message, known) in [
        (400, "txn-already-known", true),
        (400, "txn-already-in-mempool", true),
        (400, "Transaction outputs already in utxo set", true),
        (400, "Transaction already in block chain", true),
        (400, "min relay fee not met, 100 < 141", false),
        (400, "bad-txns-inputs-missingorspent", false),
        (400, "txn-same-nonwitness-data-in-mempool", false),
        (502, "upstream said txn-already-known", false),
    ] {
        let error = EsploraError::Http {
            operation: "a transaction broadcast",
            status,
            message: message.into(),
        };

        assert_eq!(already_known(&error), known, "{status} {message}");
    }
}
