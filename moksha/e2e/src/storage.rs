use crate::BrowserPeer;
use anyhow::{Context, Result, bail};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind")]
pub enum StorageFault {
    Fail,
    QuotaExceeded,
    LandThenFail,
    Delay { ms: u64 },
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum StorageOperation {
    Get,
    Set,
    Remove,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageMatcher {
    pub operation: Option<StorageOperation>,
    pub key_prefix: Option<String>,
}

impl StorageMatcher {
    pub fn set(key_prefix: impl Into<String>) -> Self {
        Self {
            operation: Some(StorageOperation::Set),
            key_prefix: Some(key_prefix.into()),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct StorageRule {
    pub matcher: StorageMatcher,
    pub fault: StorageFault,
    pub times: Option<u32>,
}

impl StorageRule {
    pub fn new(matcher: StorageMatcher, fault: StorageFault) -> Self {
        Self {
            matcher,
            fault,
            times: None,
        }
    }

    pub fn times(mut self, times: u32) -> Self {
        self.times = Some(times);
        self
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageCall {
    pub operation: StorageOperation,
    pub key: String,
    pub fault_applied: Option<String>,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum LastWriteStatus {
    None,
    Succeeded,
    Failed,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassTelemetry {
    pub queue_depth: u64,
    pub in_flight: u64,
    pub completed: u64,
    pub failed: u64,
    pub retries: u64,
    pub timeouts: u64,
    pub last_latency_ms: Option<f64>,
    pub max_latency_ms: f64,
    pub last_write: LastWriteStatus,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum BridgeErrorKind {
    Validation,
    Browser,
    Timeout,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeError {
    pub kind: BridgeErrorKind,
    pub timestamp_ms: u64,
    pub operation: String,
    pub key: String,
    pub message: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeTelemetry {
    pub file: ClassTelemetry,
    pub cache: ClassTelemetry,
    pub recent_errors: Vec<BridgeError>,
}

pub struct PageStorage<'a> {
    peer: &'a BrowserPeer,
}

impl BrowserPeer {
    pub fn storage(&self) -> PageStorage<'_> {
        PageStorage { peer: self }
    }
}

impl PageStorage<'_> {
    pub async fn set_rules(&self, rules: Vec<StorageRule>) -> Result<()> {
        let rules = serde_json::to_value(rules).context("Failed to encode storage rules")?;
        self.call("setRules", vec![rules]).await?;
        Ok(())
    }

    pub async fn clear_rules(&self) -> Result<()> {
        self.set_rules(Vec::new()).await
    }

    pub async fn journal(&self) -> Result<Vec<StorageCall>> {
        self.call_decoded("journal", Vec::new()).await
    }

    pub async fn telemetry(&self) -> Result<BridgeTelemetry> {
        self.call_decoded("telemetry", Vec::new()).await
    }

    pub async fn stored_len(&self, key: &str) -> Result<Option<u64>> {
        self.call_decoded("storedLength", vec![json!(key)]).await
    }

    pub async fn append_stored_bytes(&self, key: &str, bytes: &[u8]) -> Result<u64> {
        self.call_decoded("appendStoredBytes", vec![json!(key), json!(bytes)])
            .await
    }

    async fn call_decoded<T: DeserializeOwned>(&self, method: &str, args: Vec<Value>) -> Result<T> {
        let value = self.call(method, args).await?;
        serde_json::from_value(value)
            .with_context(|| format!("Unexpected answer from e2eStorage.{method}"))
    }

    async fn call(&self, method: &str, args: Vec<Value>) -> Result<Value> {
        const SCRIPT: &str = r#"
            const done = arguments[arguments.length - 1];
            const [method, args] = arguments;
            Promise.resolve()
              .then(() => window.e2eStorage[method](...args))
              .then(
                (value) => done({ ok: true, value: value ?? null }),
                (error) => done({ ok: false, error: String(error) }),
              );
        "#;
        let mut answer = self
            .peer
            .execute_async(SCRIPT, vec![json!(method), Value::Array(args)])
            .await
            .with_context(|| format!("Failed to call e2eStorage.{method}"))?;
        if answer["ok"] != Value::Bool(true) {
            bail!("e2eStorage.{method} failed: {}", answer["error"]);
        }
        Ok(answer["value"].take())
    }
}
