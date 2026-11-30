use super::{blob_id, decode_download, decrypt, derive_key, encrypt, DownloadedBlob, NONCE_LEN};
use crate::sync::tests::change_bytes;
use bitcoin::Network;

#[wasm_bindgen_test::wasm_bindgen_test]
fn a_skip_is_global_only_after_the_exact_body_is_verified() {
    let wallet_key = [16_u8; 32];
    let other_key = [17_u8; 32];
    let change = change_bytes(1, "another wallet");
    let local_encrypted = encrypt(&wallet_key, &change).expect("encrypt local change");
    let DownloadedBlob::Change(decoded) =
        decode_download(&wallet_key, blob_id(&local_encrypted), &local_encrypted)
            .expect("decode local change")
    else {
        panic!("a local change must decrypt")
    };
    assert_eq!(decoded, change);

    let encrypted = encrypt(&other_key, &change_bytes(2, "another wallet"))
        .expect("encrypt another wallet's change");
    let expected = blob_id(&encrypted);
    let mut wrong_body = encrypted.clone();
    wrong_body[NONCE_LEN] ^= 1;

    assert!(decode_download(&wallet_key, expected, &wrong_body).is_err());
    assert!(matches!(
        decode_download(&wallet_key, expected, &encrypted).expect("verify exact body"),
        DownloadedBlob::AddressedElsewhere
    ));
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn network_keys_are_separate_and_ciphertext_is_opaque() {
    let seed = [42_u8; 64];
    let mainnet = derive_key(&seed, Network::Bitcoin);
    let testnet = derive_key(&seed, Network::Testnet);
    assert_ne!(mainnet, testnet);
    let change = change_bytes(1, "change");
    let encrypted = encrypt(&mainnet, &change).expect("encrypt");
    assert_eq!(decrypt(&mainnet, &encrypted).expect("decrypt"), change);
    assert!(decrypt(&testnet, &encrypted).is_err());
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn one_change_has_one_ciphertext_and_blob_id() {
    let key = [7_u8; 32];
    let change = change_bytes(1, "same");
    let first = encrypt(&key, &change).expect("encrypt first copy");
    let second = encrypt(&key, &change).expect("encrypt second copy");

    assert_eq!(first, second);
    assert_eq!(blob_id(&first), blob_id(&second));
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn distinct_changes_have_distinct_nonces_and_blob_ids() {
    let key = [7_u8; 32];
    let first = encrypt(&key, &change_bytes(1, "first")).expect("encrypt first change");
    let second = encrypt(&key, &change_bytes(2, "second")).expect("encrypt second change");

    assert_ne!(&first[..NONCE_LEN], &second[..NONCE_LEN]);
    assert_ne!(blob_id(&first), blob_id(&second));
}
