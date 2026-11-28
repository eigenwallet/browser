use anyhow::{Context, Result};
use bitcoin::Network;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SeedDocumentKey {
    RememberedSeed { network: Network, id: String },
    DeviceActor,
}

impl SeedDocumentKey {
    pub(crate) fn encode(&self) -> Result<String> {
        serde_json::to_string(self).context("Could not encode a seed-document key")
    }

    pub(crate) fn decode(encoded: &str) -> Result<Self> {
        serde_json::from_str(encoded).context("Could not decode a seed-document key")
    }
}

#[cfg(test)]
mod tests;
