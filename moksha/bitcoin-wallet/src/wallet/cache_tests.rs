use super::*;

#[wasm_bindgen_test::wasm_bindgen_test]
fn an_invalid_wallet_cache_is_an_error_not_an_empty_wallet() {
    let error = deserialize_changeset("not json").expect_err("reject invalid cache");

    assert!(format!("{error:#}").contains("Failed to deserialize the stored wallet"));
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn only_restores_without_a_full_scan_marker_require_discovery() {
    assert!(requires_full_scan(SeedOrigin::Provided, false));
    assert!(!requires_full_scan(SeedOrigin::Provided, true));
    assert!(!requires_full_scan(SeedOrigin::Generated, false));
}
