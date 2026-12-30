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
    js_sys::eval(&format!(
        "globalThis.walletTestStorage.failing = {failing};"
    ))
    .expect("switch the test storage");
}

async fn open(cache_key: &str) -> BitcoinWallet {
    open_with_origin(cache_key, SeedOrigin::Provided).await
}

async fn open_with_origin(cache_key: &str, origin: SeedOrigin) -> BitcoinWallet {
    BitcoinWallet::open(
        &[7; 64],
        cache_key.to_owned(),
        Network::Regtest,
        ["http://127.0.0.1:1".to_owned()],
        origin,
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
async fn first_address_is_tracked_before_the_first_quick_sync() {
    install_storage();
    let key = "persist-test-first-address";
    let wallet = open_with_origin(key, SeedOrigin::Generated).await;
    assert!(!wallet.0.requires_full_scan.get());
    let first = wallet.first_address().unwrap();
    assert!(wallet.first_address().unwrap() == first);
    assert_eq!(revealed_index(&wallet), Some(0));

    let mut request = wallet
        .with_wallet(|w| w.start_sync_with_revealed_spks_at(0).build())
        .unwrap();
    assert!(request.next_spk_with_expected_txids().unwrap().spk == first.script_pubkey());
    assert!(request.next_spk_with_expected_txids().is_none());

    reveal_address(&wallet);
    wallet.persist_staged().await.unwrap();
    drop(wallet);

    let reopened = open(key).await;
    assert!(!reopened.0.requires_full_scan.get());
    assert_eq!(revealed_index(&reopened), Some(1));
    assert!(reopened.first_address().unwrap() == first);
    assert_eq!(revealed_index(&reopened), Some(1));
    assert!(reopened.with_wallet(|w| w.staged().is_none()).unwrap());
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_failed_write_keeps_the_changes_for_the_next_write() {
    install_storage();
    let wallet = open("persist-test-retry").await;
    reveal_address(&wallet);

    fail_writes(true);
    wallet.persist_staged().await.expect_err("the write fails");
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
    wallet.persist_staged().await.expect_err("the write fails");
    let reopened = open("persist-test-reopen").await;
    fail_writes(false);

    assert_eq!(revealed_index(&reopened), Some(0));
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_restore_requires_discovery_until_the_marker_is_stored() {
    install_storage();
    let key = "persist-test-full-scan";
    let wallet = open(key).await;
    reveal_address(&wallet);
    wallet.persist_staged().await.unwrap();
    let reopened = open(key).await;
    assert!(reopened.0.requires_full_scan.get());

    fail_writes(true);
    reopened.persist_full_scan().await.unwrap_err();
    assert!(reopened.0.requires_full_scan.get());
    fail_writes(false);
    reopened.clone().persist_full_scan().await.unwrap();
    assert!(!reopened.0.requires_full_scan.get());
    assert!(!open(key).await.0.requires_full_scan.get());
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_fee_outage_does_not_discard_a_completed_restore_scan() {
    struct Events(Cell<bool>);
    impl Emitter for Events {
        fn emit(&self, _: EngineEvent) {
            self.0.set(true);
        }
    }

    install_storage();
    let key = "persist-test-fee-outage";
    let wallet = open(key).await;
    assert!(wallet.0.requires_full_scan.get());
    js_sys::eval(
        r#"
        const savedFetch = globalThis.fetch;
        let feeRequests = 0;
        globalThis.finishWalletFetchTest = () => {
            globalThis.fetch = savedFetch;
            delete globalThis.finishWalletFetchTest;
            return feeRequests;
        };
        globalThis.fetch = async request => {
            const path = new URL(request.url).pathname;
            const id = "0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206";
            let body;
            let status = 200;
            if (path === "/block-height/0") body = id;
            else if (path === "/blocks" || path === "/blocks/0") {
                body = JSON.stringify([{
                    id, height: 0, version: 1, timestamp: 1296688602, tx_count: 1,
                    size: 285, weight: 1140, previousblockhash: null, mediantime: 1296688602,
                    merkle_root: "4a5e1e4baab89f3a32518a88c31bc87f618f76673e2cc77ab2127b7afdeda33b",
                    nonce: 2, bits: 0x207fffff, difficulty: 1
                }]);
            } else if (path.startsWith("/scripthash/")) body = "[]";
            else if (path === "/fee-estimates") {
                feeRequests++;
                status = 503;
                body = "unavailable";
            } else throw Error("unexpected request");
            return Object.defineProperty(new Response(body, { status }), "url", { value: request.url });
        };
        "#,
    )
    .unwrap();
    let events = Events(Cell::new(false));
    let result = wallet.full_scan(true, &events).await;
    let requests = js_sys::eval("globalThis.finishWalletFetchTest()").unwrap();
    assert_eq!(requests.as_f64(), Some(1.0));
    let err = result.expect_err("the backup fee is unavailable");
    assert!(err.to_string().contains("on-chain backup fee"), "{err:#}");
    assert!(
        !events.0.get(),
        "a failed fee estimate cannot publish a balance"
    );
    assert!(!wallet.0.requires_full_scan.get());
    let reopened = open(key).await;
    assert!(!reopened.0.requires_full_scan.get());
    assert_eq!(revealed_index(&reopened), Some(0));
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn subscriptions_share_a_channel_before_the_first_status_request() {
    use bdk_wallet::bitcoin::ScriptBuf;
    use futures::FutureExt;
    use swap_env::env::{GetConfig, Regtest};

    struct NoEvents;
    impl Emitter for NoEvents {
        fn emit(&self, _: EngineEvent) {
            panic!("subscribing should not publish wallet events");
        }
    }

    install_storage();
    let wallet = open("subscription-test").await;
    let handle =
        crate::btc_wallet::handle(wallet.clone(), false, &Regtest::get_config(), NoEvents).unwrap();
    let subscribe = |id: Txid, script: ScriptBuf| {
        handle
            .subscribe_to(Box::new((id, script)))
            .now_or_never()
            .expect("register the channel before yielding to the network")
    };
    let id = "11".repeat(32).parse().unwrap();
    let first = subscribe(id, ScriptBuf::new());
    let second = subscribe(id, ScriptBuf::new());
    let other_script = subscribe(id, ScriptBuf::from_bytes(vec![81]));
    let other_tx = subscribe("22".repeat(32).parse().unwrap(), ScriptBuf::new());
    assert!(first.receiver.same_channel(&second.receiver));
    assert!(!first.receiver.same_channel(&other_script.receiver));
    assert!(!first.receiver.same_channel(&other_tx.receiver));
    assert_eq!(wallet.with_subscriptions(|map| map.len()), 3);
    drop((first, second, other_script, other_tx));
    let (sent, received) = futures::channel::oneshot::channel();
    wasm_bindgen_futures::spawn_local(async move { sent.send(()).unwrap() });
    received.await.unwrap();
    assert!(wallet.with_subscriptions(|map| map.is_empty()));
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_delayed_report_cannot_publish_an_old_chain_tip() -> Result<()> {
    use bdk_wallet::bitcoin::hashes::Hash;
    use bdk_wallet::chain::BlockId;
    use wasm_bindgen_futures::JsFuture;

    struct Tips(RefCell<Vec<u32>>);
    impl Emitter for Tips {
        fn emit(&self, event: EngineEvent) {
            if let EngineEvent::BitcoinWalletStatus(status) = event {
                self.0.borrow_mut().push(status.chain_height);
            }
        }
    }

    fn advance(wallet: &BitcoinWallet, height: u32, tag: u8) -> Result<()> {
        wallet.with_wallet(|wallet| {
            let block = BlockId {
                height,
                hash: BlockHash::from_byte_array([tag; 32]),
            };
            wallet.apply_update(bdk_wallet::Update {
                chain: Some(wallet.latest_checkpoint().insert(block)),
                ..Default::default()
            })
        })??;
        Ok(())
    }

    install_storage();
    let wallet = BitcoinWallet::open(
        &[7; 64],
        "persist-test-delayed-fee".to_owned(),
        Network::Regtest,
        [
            "http://127.0.0.1:1".to_owned(),
            "http://127.0.0.1:2".to_owned(),
        ],
        SeedOrigin::Generated,
    )
    .await
    .unwrap();
    let waiting = js_sys::eval(
        r#"
        const savedFetch = globalThis.fetch;
        let signal, failed = false;
        const waiting = new Promise(resolve => signal = resolve);
        const held = new Promise(resolve => globalThis.resumeFee = resolve);
        globalThis.restoreFeeFetch = () => {
            globalThis.fetch = savedFetch;
            delete globalThis.resumeFee;
            delete globalThis.restoreFeeFetch;
        };
        globalThis.fetch = async request => {
            const {port, pathname} = new URL(request.url);
            let body = "{}";
            let status = 200;
            if (pathname === "/block-height/0") {
                body = "0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206";
            } else if (pathname !== "/fee-estimates") throw Error("unexpected request");
            else if (port === "2") {
                signal();
                await held;
            } else if (!failed) {
                failed = true;
                status = 503;
            }
            return Object.defineProperty(new Response(body, { status }), "url", { value: request.url });
        };
        waiting
        "#,
    )
    .unwrap();
    let tips = Tips(RefCell::new(Vec::new()));
    let first = wallet.report_balance(false, &tips);
    let second = async {
        JsFuture::from(js_sys::Promise::resolve(&waiting))
            .await
            .unwrap();
        advance(&wallet, 1, 3)?;
        wallet.report_balance(false, &tips).await
    };
    futures::pin_mut!(first, second);
    let finished = futures::future::select(first, second).await;
    js_sys::eval("globalThis.resumeFee(); globalThis.restoreFeeFetch()").unwrap();
    let futures::future::Either::Right((result, delayed)) = finished else {
        panic!("the fallback did not wait for the newer report");
    };
    result?;
    delayed.await?;
    assert_eq!(tips.0.borrow().as_slice(), [1, 1]);

    futures::FutureExt::now_or_never(wallet.report_balance(false, &tips))
        .expect("ready with cached fees and no writes")?;
    tips.0.borrow_mut().clear();
    let unsaved = UNSAVED.with(Rc::clone);
    let guard = unsaved.try_lock().expect("idle");
    let queued = wallet.report_balance(false, &tips);
    futures::pin_mut!(queued);
    assert!(futures::poll!(queued.as_mut()).is_pending());
    advance(&wallet, 2, 4)?;
    drop(guard);
    wallet.report_balance(false, &tips).await?;
    queued.await?;
    assert_eq!(tips.0.borrow().as_slice(), [2, 2]);
    Ok(())
}
