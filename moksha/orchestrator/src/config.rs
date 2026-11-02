use std::path::Path;

use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use url::Url;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub source: Source,
    pub page: Page,
    pub cloudflare: Cloudflare,
    pub sync_server: SyncServer,
    pub promtail: Option<PromtailConfig>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SyncServer {
    pub whitelist_url: Url,
    pub max_peer_bytes: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PromtailConfig {
    pub loki_push_url: Url,
    pub loki_push_token: String,
    pub instance: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Source {
    pub repository: Url,
    pub github_token: String,
}

#[derive(Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Network {
    Mainnet,
    Testnet,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Page {
    pub network: Network,
    pub maker_address: String,
    pub hostname: String,
    pub sync_server_urls: Vec<Url>,
    pub local_port: Option<u16>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Cloudflare {
    pub tunnel_token: String,
}

impl Config {
    pub fn load(path: &Path) -> Result<Self> {
        let text = std::fs::read_to_string(path)
            .with_context(|| format!("Could not read {}", path.display()))?;
        Self::parse(&text).with_context(|| format!("{} is not a valid config", path.display()))
    }

    pub fn parse(text: &str) -> Result<Self> {
        let config: Self = toml::from_str(text)?;
        config.validate()?;
        Ok(config)
    }

    fn validate(&self) -> Result<()> {
        let url = &self.sync_server.whitelist_url;
        ensure!(
            url.scheme() == "https"
                && url.host_str().is_some()
                && url.username().is_empty()
                && url.password().is_none(),
            "[sync_server] whitelist_url must be an HTTPS URL without credentials"
        );
        ensure!(
            self.sync_server.max_peer_bytes > 0,
            "[sync_server] max_peer_bytes must be positive"
        );
        let repository = &self.source.repository;
        ensure!(
            repository.scheme() == "https" && repository.host_str().is_some(),
            "[source] repository must be an https:// URL"
        );
        ensure!(
            repository.username().is_empty() && repository.password().is_none(),
            "[source] repository must not carry a username or password; put the token in github_token"
        );
        ensure!(
            !self.source.github_token.is_empty(),
            "[source] github_token is empty"
        );

        let maker_address = self.page.maker_address.trim();
        ensure!(
            maker_address.starts_with('/') && !maker_address.chars().any(char::is_whitespace),
            "[page] maker_address must be a nonempty multiaddress without whitespace"
        );

        let hostname = &self.page.hostname;
        ensure!(
            !hostname.is_empty()
                && hostname
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'.'),
            "[page] hostname must be a bare DNS name, got {hostname:?}"
        );
        ensure!(
            !self.page.sync_server_urls.is_empty(),
            "[page] sync_server_urls is empty; list at least one https:// sync server (the page has no built-in one)"
        );
        for url in &self.page.sync_server_urls {
            ensure!(
                url.scheme() == "https",
                "[page] sync_server_urls: {url} is not https://"
            );
        }

        ensure!(
            !self.cloudflare.tunnel_token.is_empty(),
            "[cloudflare] tunnel_token is empty"
        );
        if let Some(promtail) = &self.promtail {
            let url = &promtail.loki_push_url;
            ensure!(
                url.scheme() == "https" && url.host_str().is_some(),
                "[promtail] loki_push_url must be an https:// URL"
            );
            ensure!(
                url.username().is_empty() && url.password().is_none(),
                "[promtail] loki_push_url must not carry credentials; use loki_push_token"
            );
            for (name, value) in [
                ("loki_push_token", &promtail.loki_push_token),
                ("instance", &promtail.instance),
            ] {
                ensure!(
                    !value.trim().is_empty() && !value.chars().any(char::is_control),
                    "[promtail] {name} must be non-empty and contain no control characters"
                );
            }
        }
        Ok(())
    }
}

impl Network {
    pub fn as_str(self) -> &'static str {
        match self {
            Network::Mainnet => "mainnet",
            Network::Testnet => "testnet",
        }
    }
}

impl Page {
    pub fn all_sync_server_urls(&self) -> Vec<String> {
        self.sync_server_urls
            .iter()
            .map(|url| url.as_str().trim_end_matches('/').to_owned())
            .collect()
    }
}
