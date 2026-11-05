use super::*;

#[wasm_bindgen_test::wasm_bindgen_test]
async fn extension_cache_put_get_replace_and_remove() {
    let key = format!("cache-test-{}", uuid::Uuid::new_v4());
    assert_eq!(get(&key).await.expect("read absent cache entry"), None);

    put(&key, "first").await.expect("put cache entry");
    assert_eq!(
        get(&key).await.expect("read first cache entry"),
        Some("first".to_owned())
    );

    put(&key, "second").await.expect("replace cache entry");
    assert_eq!(
        get(&key).await.expect("read replacement cache entry"),
        Some("second".to_owned())
    );

    remove(&key).await.expect("remove cache entry");
    assert_eq!(get(&key).await.expect("read removed cache entry"), None);
}
