use anyhow::Result;

mod platform {
    use super::*;
    use indexed_db_futures::{
        database::Database,
        prelude::*,
        transaction::{TransactionDurability, TransactionMode, TransactionOptions},
    };

    const DATABASE: &str = "eigenwallet-cache";
    const STORE: &str = "bdk_changesets";

    pub(super) async fn get(key: &str) -> Result<Option<String>> {
        let database = open().await?;
        let transaction = database
            .transaction(STORE)
            .build()
            .map_err(|error| anyhow::anyhow!("Failed to start a BDK cache read: {error}"))?;
        let store = transaction
            .object_store(STORE)
            .map_err(|error| anyhow::anyhow!("Failed to open the BDK cache store: {error}"))?;
        let value = store
            .get::<String, _, _>(key)
            .primitive()
            .map_err(|error| {
                anyhow::anyhow!("Failed to request the cached BDK changeset: {error}")
            })?
            .await
            .map_err(|error| anyhow::anyhow!("Failed to read the cached BDK changeset: {error}"))?;
        transaction
            .commit()
            .await
            .map_err(|error| anyhow::anyhow!("Failed to finish the BDK cache read: {error}"))?;

        Ok(value)
    }

    pub(super) async fn put(key: &str, value: &str) -> Result<()> {
        let database = open().await?;
        let options = TransactionOptions::new().with_durability(TransactionDurability::Strict);
        let transaction = database
            .transaction(STORE)
            .with_mode(TransactionMode::Readwrite)
            .with_options(options)
            .build()
            .map_err(|error| anyhow::anyhow!("Failed to start a BDK cache write: {error}"))?;
        let store = transaction
            .object_store(STORE)
            .map_err(|error| anyhow::anyhow!("Failed to open the BDK cache store: {error}"))?;
        store
            .put(value)
            .with_key(key)
            .primitive()
            .map_err(|error| {
                anyhow::anyhow!("Failed to request the BDK cache replacement: {error}")
            })?
            .await
            .map_err(|error| {
                anyhow::anyhow!("Failed to replace the cached BDK changeset: {error}")
            })?;
        transaction
            .commit()
            .await
            .map_err(|error| anyhow::anyhow!("Failed to commit the BDK cache replacement: {error}"))
    }

    pub(super) async fn remove(key: &str) -> Result<()> {
        let database = open().await?;
        let options = TransactionOptions::new().with_durability(TransactionDurability::Strict);
        let transaction = database
            .transaction(STORE)
            .with_mode(TransactionMode::Readwrite)
            .with_options(options)
            .build()
            .map_err(|error| anyhow::anyhow!("Failed to start a BDK cache deletion: {error}"))?;
        let store = transaction
            .object_store(STORE)
            .map_err(|error| anyhow::anyhow!("Failed to open the BDK cache store: {error}"))?;
        store
            .delete(key)
            .primitive()
            .map_err(|error| anyhow::anyhow!("Failed to request BDK cache deletion: {error}"))?
            .await
            .map_err(|error| anyhow::anyhow!("Failed to delete the BDK cache entry: {error}"))?;
        transaction
            .commit()
            .await
            .map_err(|error| anyhow::anyhow!("Failed to commit the BDK cache deletion: {error}"))
    }

    async fn open() -> Result<Database> {
        Database::open(DATABASE)
            .with_on_upgrade_needed(|_, database| {
                database.create_object_store(STORE).build()?;
                Ok(())
            })
            .await
            .map_err(|error| anyhow::anyhow!("Failed to open the BDK cache: {error}"))
    }
}

pub(crate) async fn get(key: &str) -> Result<Option<String>> {
    platform::get(key).await
}

pub(crate) async fn put(key: &str, value: &str) -> Result<()> {
    platform::put(key, value).await
}

pub(crate) async fn remove(key: &str) -> Result<()> {
    platform::remove(key).await
}

#[cfg(test)]
mod browser_tests {
    use super::*;

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires browser IndexedDB"]
    async fn indexed_db_put_get_replace_and_remove() {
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
}
