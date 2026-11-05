use anyhow::Result;

pub(crate) async fn get(key: &str) -> Result<Option<String>> {
    crate::extension_storage::get(&format!("cache:{key}")).await
}

pub(crate) async fn put(key: &str, value: &str) -> Result<()> {
    crate::extension_storage::put(&format!("cache:{key}"), value).await
}

pub(crate) async fn remove(key: &str) -> Result<()> {
    crate::extension_storage::remove(&format!("cache:{key}")).await
}

#[cfg(test)]
mod browser_tests;
