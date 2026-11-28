use anyhow::Result;

pub async fn get(key: &str) -> Result<Option<String>> {
    crate::extension_storage::get(&format!("cache:{key}")).await
}

pub async fn put(key: &str, value: &str) -> Result<()> {
    crate::extension_storage::put(&format!("cache:{key}"), value).await
}

pub async fn remove(key: &str) -> Result<()> {
    crate::extension_storage::remove(&format!("cache:{key}")).await
}
