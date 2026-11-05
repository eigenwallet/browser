use super::*;

#[wasm_bindgen_test::wasm_bindgen_test]
fn swap_keys_round_trip_through_one_serde_representation() {
    let swap_id = Uuid::from_u128(7);
    let actor = ActorId::from([3_u8; 16]);
    let peer_id = test_peer();
    let address = "/ip4/127.0.0.1/tcp/9939".parse().expect("valid address");
    let keys = [
        SwapDocumentKey::SwapField {
            swap_id,
            field: SwapField::MakerPeer,
        },
        SwapDocumentKey::SwapField {
            swap_id,
            field: SwapField::MoneroAddress,
        },
        SwapDocumentKey::SwapField {
            swap_id,
            field: SwapField::TransferProof,
        },
        SwapDocumentKey::SwapField {
            swap_id,
            field: SwapField::AutoResume,
        },
        SwapDocumentKey::StateEntry {
            swap_id,
            entry_id: StateEntryId::new(42, actor).expect("valid entry id"),
        },
        SwapDocumentKey::PeerAddress { peer_id, address },
    ];

    for key in keys {
        let encoded = key.encode().expect("encode key");
        assert_eq!(SwapDocumentKey::decode(&encoded).expect("decode key"), key);
    }
}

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
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn malformed_or_unvalidated_keys_are_rejected() {
    assert!(SwapDocumentKey::decode("state/1/actor/swap").is_err());
    assert!(SeedDocumentKey::decode("actor").is_err());

    let encoded = SwapDocumentKey::StateEntry {
        swap_id: Uuid::nil(),
        entry_id: StateEntryId::new(1, ActorId::from([1_u8; 16])).expect("valid entry id"),
    }
    .encode()
    .expect("encode key");
    assert!(SwapDocumentKey::decode(
        &encoded.replace("0000000000000000001", "-000000000000000001")
    )
    .is_err());
    assert!(SwapDocumentKey::decode(&encoded.replace(
        "01010101010101010101010101010101",
        "010101010101010101010101010101"
    ))
    .is_err());
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn state_range_contains_every_order_for_one_swap_only() {
    let swap = Uuid::from_u128(1);
    let other = Uuid::from_u128(2);
    let range = SwapDocumentKey::state_range(swap).expect("state range");
    for key in [
        SwapDocumentKey::StateEntry {
            swap_id: swap,
            entry_id: StateEntryId::new(0, ActorId::from([0_u8; 16])).expect("first entry"),
        },
        SwapDocumentKey::StateEntry {
            swap_id: swap,
            entry_id: StateEntryId::new(99, ActorId::from([9_u8; 16])).expect("middle entry"),
        },
        SwapDocumentKey::StateEntry {
            swap_id: swap,
            entry_id: StateEntryId::new(i64::MAX, ActorId::from([u8::MAX; 16]))
                .expect("last entry"),
        },
    ] {
        assert!(range.contains(&key.encode().expect("encode state key")));
    }
    let other = SwapDocumentKey::StateEntry {
        swap_id: other,
        entry_id: StateEntryId::new(1, ActorId::from([1_u8; 16])).expect("other entry"),
    };
    assert!(!range.contains(&other.encode().expect("encode other key")));
}

fn test_peer() -> PeerId {
    let mut secret = [5_u8; 32];
    libp2p::identity::Keypair::ed25519_from_bytes(&mut secret)
        .expect("valid key")
        .public()
        .to_peer_id()
}
