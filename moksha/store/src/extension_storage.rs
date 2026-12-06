use js_sys::Reflect;
use serde::de::DeserializeOwned;
use serde::Serialize;
use wasm_bindgen::prelude::wasm_bindgen;
use wasm_bindgen::JsValue;

#[derive(Debug, thiserror::Error)]
pub enum StorageError {
    #[error("Could not inspect extension storage: {0}")]
    BridgeInspect(String),
    #[error("The engine requires extension storage")]
    BridgeMissing,
    #[error("Extension storage read failed for {key}: {message}")]
    ReadFailed { key: String, message: String },
    #[error("Extension storage write failed for {key}: {message}")]
    WriteFailed { key: String, message: String },
    #[error("Extension storage removal failed for {key}: {message}")]
    RemoveFailed { key: String, message: String },
    #[error("Could not serialize extension storage value for {key}: {message}")]
    Serialize { key: String, message: String },
    #[error("Invalid extension storage value for {key}: {message}")]
    Deserialize { key: String, message: String },
}

pub fn require_bridge() -> Result<(), StorageError> {
    let bridge = Reflect::get(&js_sys::global(), &"mokshaExtensionStorage".into())
        .map_err(|error| StorageError::BridgeInspect(format!("{error:?}")))?;
    if !bridge.is_function() {
        return Err(StorageError::BridgeMissing);
    }
    Ok(())
}

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(catch, js_name = mokshaExtensionStorage)]
    async fn request(operation: &str, key: &str, value: JsValue) -> Result<JsValue, JsValue>;
}

pub(crate) async fn get<T: DeserializeOwned>(key: &str) -> Result<Option<T>, StorageError> {
    let value = request("get", key, JsValue::NULL).await.map_err(|error| {
        StorageError::ReadFailed {
            key: key.to_owned(),
            message: format!("{error:?}"),
        }
    })?;
    serde_wasm_bindgen::from_value(value).map_err(|error| StorageError::Deserialize {
        key: key.to_owned(),
        message: error.to_string(),
    })
}

pub(crate) async fn put<T: Serialize + ?Sized>(key: &str, value: &T) -> Result<(), StorageError> {
    let value = serde_wasm_bindgen::to_value(value).map_err(|error| StorageError::Serialize {
        key: key.to_owned(),
        message: error.to_string(),
    })?;
    request("set", key, value)
        .await
        .map_err(|error| StorageError::WriteFailed {
            key: key.to_owned(),
            message: format!("{error:?}"),
        })?;
    Ok(())
}

pub(crate) async fn remove(key: &str) -> Result<(), StorageError> {
    request("remove", key, JsValue::NULL)
        .await
        .map_err(|error| StorageError::RemoveFailed {
            key: key.to_owned(),
            message: format!("{error:?}"),
        })?;
    Ok(())
}

#[cfg(test)]
mod tests;
