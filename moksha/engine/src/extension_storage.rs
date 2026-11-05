use anyhow::{Context, Result};
use serde::{de::DeserializeOwned, Serialize};
use wasm_bindgen::prelude::*;

pub(crate) fn require_bridge() -> Result<()> {
    let bridge = js_sys::Reflect::get(&js_sys::global(), &"mokshaExtensionStorage".into())
        .map_err(|error| anyhow::anyhow!("Could not inspect extension storage: {error:?}"))?;
    anyhow::ensure!(
        bridge.is_function(),
        "The engine requires extension storage"
    );
    Ok(())
}

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(catch, js_name = mokshaExtensionStorage)]
    async fn request(operation: &str, key: &str, value: JsValue) -> Result<JsValue, JsValue>;
}

pub(crate) async fn get<T: DeserializeOwned>(key: &str) -> Result<Option<T>> {
    #[cfg(test)]
    crate::test_storage::ensure_installed();
    let value = request("get", key, JsValue::NULL)
        .await
        .map_err(|error| anyhow::anyhow!("Extension storage read failed: {error:?}"))?;
    serde_wasm_bindgen::from_value(value).context("Invalid extension storage value")
}

pub(crate) async fn put<T: Serialize + ?Sized>(key: &str, value: &T) -> Result<()> {
    #[cfg(test)]
    crate::test_storage::ensure_installed();
    let value = serde_wasm_bindgen::to_value(value)
        .context("Could not serialize extension storage value")?;
    request("set", key, value)
        .await
        .map_err(|error| anyhow::anyhow!("Extension storage write failed: {error:?}"))?;
    Ok(())
}

pub(crate) async fn remove(key: &str) -> Result<()> {
    #[cfg(test)]
    crate::test_storage::ensure_installed();
    request("remove", key, JsValue::NULL)
        .await
        .map_err(|error| anyhow::anyhow!("Extension storage removal failed: {error:?}"))?;
    Ok(())
}

#[cfg(test)]
mod tests;
