use super::*;

fn install_storage() {
    js_sys::eval(
        r#"
globalThis.walletTestStorage = { values: new Map(), failing: false };
globalThis.mokshaExtensionStorage = async (operation, key, value) => {
  const storage = globalThis.walletTestStorage;
  if (operation === 'get') return storage.values.has(key) ? storage.values.get(key) : null;
  if (storage.failing) throw new Error('disk full');
  if (operation === 'set') storage.values.set(key, value);
  if (operation === 'remove') storage.values.delete(key);
  return null;
};
"#,
    )
    .expect("install the test storage");
}

fn fail_writes(failing: bool) {
    js_sys::eval(&format!("globalThis.walletTestStorage.failing = {failing};"))
        .expect("switch the test storage");
}

async fn open(cache_key: &str) -> BitcoinWallet {
    BitcoinWallet::open(
        &[7; 64],
        cache_key.to_owned(),
        Network::Regtest,
        ["http://127.0.0.1:1".to_owned()],
        SeedOrigin::Provided,
    )
    .await
    .expect("open the wallet")
}

fn reveal_address(wallet: &BitcoinWallet) {
    wallet
        .with_wallet(|wallet| wallet.reveal_next_address(KeychainKind::External))
        .expect("reveal an address");
}

fn revealed_index(wallet: &BitcoinWallet) -> Option<u32> {
    wallet
        .with_wallet(|wallet| wallet.derivation_index(KeychainKind::External))
        .expect("read the revealed index")
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_failed_write_keeps_the_changes_for_the_next_write() {
    install_storage();
    let wallet = open("persist-test-retry").await;
    reveal_address(&wallet);

    fail_writes(true);
    wallet
        .persist_staged()
        .await
        .expect_err("the write fails");
    fail_writes(false);
    wallet.persist_staged().await.expect("the write succeeds");

    let stored = cached_changeset("persist-test-retry")
        .await
        .expect("read the stored wallet")
        .expect("a stored wallet");
    assert!(
        !stored.indexer.last_revealed.is_empty(),
        "the stored wallet keeps the revealed address"
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_wallet_that_opens_again_after_a_failed_write_keeps_the_changes() {
    install_storage();
    let wallet = open("persist-test-reopen").await;
    reveal_address(&wallet);

    fail_writes(true);
    wallet
        .persist_staged()
        .await
        .expect_err("the write fails");
    let reopened = open("persist-test-reopen").await;
    fail_writes(false);

    assert_eq!(revealed_index(&reopened), Some(0));
}
