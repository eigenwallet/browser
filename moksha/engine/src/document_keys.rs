use anyhow::{Context, Result};
use automerge::ActorId;
use bdk_wallet::bitcoin::Network;
use libp2p::{Multiaddr, PeerId};
use serde::{Deserialize, Serialize};
use std::ops::RangeInclusive;
use uuid::Uuid;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SwapDocumentKey {
    SwapField {
        swap_id: Uuid,
        field: SwapField,
    },
    StateEntry {
        swap_id: Uuid,
        entry_id: StateEntryId,
    },
    PeerAddress {
        peer_id: PeerId,
        address: Multiaddr,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SeedDocumentKey {
    RememberedSeed { network: Network, id: String },
    DeviceActor,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SwapField {
    MakerPeer,
    MoneroAddress,
    TransferProof,
    AutoResume,
    ApolloProgress,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(crate) struct WriteStamp {
    #[serde(with = "stored_micros")]
    micros: i64,
    #[serde(with = "stored_actor")]
    actor: ActorId,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(crate) struct StateEntryId {
    #[serde(with = "stored_micros")]
    micros: i64,
    #[serde(with = "stored_actor")]
    actor: ActorId,
}

#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub(crate) struct StateOrder {
    micros: i64,
    actor: ActorId,
}

impl SwapDocumentKey {
    pub(crate) fn encode(&self) -> Result<String> {
        serde_json::to_string(self).context("Could not encode a swap-document key")
    }

    pub(crate) fn decode(encoded: &str) -> Result<Self> {
        serde_json::from_str(encoded).context("Could not decode a swap-document key")
    }

    pub(crate) fn state_range(swap_id: Uuid) -> Result<RangeInclusive<String>> {
        let first = Self::StateEntry {
            swap_id,
            entry_id: StateEntryId::new(0, ActorId::from([0_u8; 16]))?,
        }
        .encode()?;
        let last = Self::StateEntry {
            swap_id,
            entry_id: StateEntryId::new(i64::MAX, ActorId::from([u8::MAX; 16]))?,
        }
        .encode()?;
        Ok(first..=last)
    }
}

impl SeedDocumentKey {
    pub(crate) fn encode(&self) -> Result<String> {
        serde_json::to_string(self).context("Could not encode a seed-document key")
    }

    pub(crate) fn decode(encoded: &str) -> Result<Self> {
        serde_json::from_str(encoded).context("Could not decode a seed-document key")
    }
}

impl WriteStamp {
    pub(crate) fn new(micros: i64, actor: ActorId) -> Result<Self> {
        validate_stamp(micros, &actor)?;
        Ok(Self { micros, actor })
    }

    pub(crate) fn order(&self) -> StateOrder {
        StateOrder {
            micros: self.micros,
            actor: self.actor.clone(),
        }
    }
}

impl StateEntryId {
    pub(crate) fn new(micros: i64, actor: ActorId) -> Result<Self> {
        validate_stamp(micros, &actor)?;
        Ok(Self { micros, actor })
    }

    pub(crate) fn order(&self) -> StateOrder {
        StateOrder {
            micros: self.micros,
            actor: self.actor.clone(),
        }
    }
}

impl StateOrder {
    #[cfg(test)]
    pub(crate) fn new(micros: i64, actor: ActorId) -> Result<Self> {
        validate_stamp(micros, &actor)?;
        Ok(Self { micros, actor })
    }

    pub(crate) fn micros(&self) -> i64 {
        self.micros
    }
}

fn validate_stamp(micros: i64, actor: &ActorId) -> Result<()> {
    anyhow::ensure!(micros >= 0, "A document timestamp must not be negative");
    anyhow::ensure!(
        actor.to_bytes().len() == 16,
        "A document actor must contain exactly 16 bytes"
    );
    Ok(())
}

mod stored_micros {
    use serde::{de::Error as _, Deserialize, Deserializer, Serializer};

    pub(super) fn serialize<S>(micros: &i64, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        serializer.serialize_str(&format!("{micros:019}"))
    }

    pub(super) fn deserialize<'de, D>(deserializer: D) -> Result<i64, D::Error>
    where
        D: Deserializer<'de>,
    {
        let encoded = String::deserialize(deserializer)?;
        if encoded.len() != 19 || !encoded.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err(D::Error::custom(
                "a document timestamp must contain 19 decimal digits",
            ));
        }
        let micros = encoded.parse::<i64>().map_err(D::Error::custom)?;
        if micros < 0 {
            return Err(D::Error::custom(
                "a document timestamp must not be negative",
            ));
        }
        Ok(micros)
    }
}

mod stored_actor {
    use automerge::ActorId;
    use serde::{de::Error as _, Deserialize, Deserializer, Serializer};

    pub(super) fn serialize<S>(actor: &ActorId, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        serializer.serialize_str(&actor.to_hex_string())
    }

    pub(super) fn deserialize<'de, D>(deserializer: D) -> Result<ActorId, D::Error>
    where
        D: Deserializer<'de>,
    {
        let encoded = String::deserialize(deserializer)?;
        let actor = ActorId::try_from(encoded.as_str()).map_err(D::Error::custom)?;
        if actor.to_bytes().len() != 16 {
            return Err(D::Error::custom(
                "a document actor must contain exactly 16 bytes",
            ));
        }
        Ok(actor)
    }
}

#[cfg(test)]
mod tests;
