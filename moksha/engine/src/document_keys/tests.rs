use super::*;

#[wasm_bindgen_test::wasm_bindgen_test]
fn seed_keys_round_trip_through_one_serde_representation() {
    for key in [
        SeedDocumentKey::RememberedSeed {
            network: Network::Testnet,
            id: "wallet".to_owned(),
        },
        SeedDocumentKey::DeviceActor,
    ] {
        let encoded = key.encode().expect("encode key");
        assert_eq!(SeedDocumentKey::decode(&encoded).expect("decode key"), key);
    }
    assert!(SeedDocumentKey::decode("actor").is_err());
}
