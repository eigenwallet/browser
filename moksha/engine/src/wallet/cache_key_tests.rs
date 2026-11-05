use super::*;

#[wasm_bindgen_test::wasm_bindgen_test]
fn the_same_seed_has_separate_network_caches() {
    let mnemonic: Mnemonic =
        "start muffin output title parent broccoli below zero juice parent square rhythm"
            .parse()
            .expect("valid mnemonic");
    assert_ne!(
        wallet_key(&mnemonic, Network::Bitcoin).expect("mainnet key"),
        wallet_key(&mnemonic, Network::Testnet).expect("testnet key")
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn scan_kind_matches_wallet_origin_and_cache() {
    assert!(!requires_full_scan(true, false));
    assert!(!requires_full_scan(true, true));
    assert!(requires_full_scan(false, false));
    assert!(!requires_full_scan(false, true));
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn an_invalid_wallet_cache_is_an_error_not_an_empty_wallet() {
    let error = deserialize_changeset("not json").expect_err("reject invalid cache");

    assert!(format!("{error:#}").contains("Failed to deserialize the stored wallet"));
}
