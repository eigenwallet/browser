use super::*;

#[wasm_bindgen_test::wasm_bindgen_test]
fn an_invalid_wallet_cache_is_an_error_not_an_empty_wallet() {
    let error = deserialize_changeset("not json").expect_err("reject invalid cache");

    assert!(format!("{error:#}").contains("Failed to deserialize the stored wallet"));
}
