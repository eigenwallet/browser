#[cfg(doc)]
use crate::command::Command;
use anyhow::{Context as _, Result};
use libp2p::Multiaddr;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::fmt;
use std::str::FromStr;
use typeshare::typeshare;

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(try_from = "Vec<String>")]
pub struct SyncServerUrls(Vec<SyncServerUrl>);

#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd)]
struct SyncServerUrl(String);

impl SyncServerUrls {
    pub fn into_urls(self) -> Vec<String> {
        self.0.into_iter().map(|url| url.0).collect()
    }
}

impl TryFrom<Vec<String>> for SyncServerUrls {
    type Error = anyhow::Error;

    fn try_from(values: Vec<String>) -> Result<Self> {
        let mut seen = BTreeSet::new();
        let mut urls = Vec::with_capacity(values.len());
        for value in values {
            let url = SyncServerUrl::try_from(value)?;
            anyhow::ensure!(
                seen.insert(url.clone()),
                "A sync server URL is configured more than once: {}",
                url.0
            );
            urls.push(url);
        }
        Ok(Self(urls))
    }
}

impl TryFrom<String> for SyncServerUrl {
    type Error = anyhow::Error;

    fn try_from(value: String) -> Result<Self> {
        let value = value.trim();
        anyhow::ensure!(!value.is_empty(), "A sync server URL is empty");
        let (_, authority_and_path) = value
            .split_once("://")
            .context("A sync server URL must contain an authority")?;
        let raw_authority = authority_and_path
            .split(['/', '?', '#'])
            .next()
            .context("A sync server URL has no authority")?;
        anyhow::ensure!(
            !raw_authority.contains('@'),
            "A sync server URL must not contain user information"
        );
        let url = url::Url::parse(value).context("Not a valid sync server URL")?;
        anyhow::ensure!(
            matches!(url.scheme(), "http" | "https"),
            "A sync server URL must use http or https"
        );
        anyhow::ensure!(url.host().is_some(), "A sync server URL has no host");
        anyhow::ensure!(
            url.username().is_empty() && url.password().is_none(),
            "A sync server URL must not contain user information"
        );
        anyhow::ensure!(
            url.query().is_none(),
            "A sync server URL must not contain a query string"
        );
        anyhow::ensure!(
            url.fragment().is_none(),
            "A sync server URL must not contain a fragment"
        );

        Ok(Self(url.as_str().trim_end_matches('/').to_owned()))
    }
}

#[typeshare(serialized_as = "string")]
#[derive(Clone, Debug, Deserialize)]
#[serde(try_from = "String")]
pub struct MoneroNodeUrl(url::Url);

impl MoneroNodeUrl {
    pub fn as_str(&self) -> &str {
        self.0.as_str()
    }
}

impl TryFrom<String> for MoneroNodeUrl {
    type Error = anyhow::Error;

    fn try_from(value: String) -> Result<Self> {
        let url = url::Url::parse(&value).context("Not a valid URL")?;

        if !matches!(url.scheme(), "http" | "https") {
            anyhow::bail!("A Monero node URL must use http or https");
        }

        Ok(Self(url))
    }
}

impl fmt::Display for MoneroNodeUrl {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}", self.0)
    }
}

#[typeshare(serialized_as = "string")]
#[derive(Clone, Debug, Deserialize)]
#[serde(try_from = "String")]
pub struct MakerMultiaddr(Multiaddr);

impl MakerMultiaddr {
    pub fn as_multiaddr(&self) -> &Multiaddr {
        &self.0
    }
}

impl TryFrom<String> for MakerMultiaddr {
    type Error = libp2p::multiaddr::Error;

    fn try_from(value: String) -> std::result::Result<Self, Self::Error> {
        Multiaddr::from_str(&value).map(Self)
    }
}

impl fmt::Display for MakerMultiaddr {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}", self.0)
    }
}

impl Serialize for MakerMultiaddr {
    fn serialize<S>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}
