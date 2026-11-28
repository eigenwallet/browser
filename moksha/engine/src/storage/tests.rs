use super::*;

#[wasm_bindgen_test::wasm_bindgen_test]
fn the_same_seed_has_separate_network_caches() {
    let mnemonic: bip39::Mnemonic =
        "start muffin output title parent broccoli below zero juice parent square rhythm"
            .parse()
            .expect("valid mnemonic");
    let fingerprint = crate::open_wallet::fingerprint(&mnemonic);
    assert_ne!(
        bitcoin_cache_key(Network::Bitcoin, &fingerprint).expect("mainnet key"),
        bitcoin_cache_key(Network::Testnet, &fingerprint).expect("testnet key")
    );
}
