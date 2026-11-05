pub mod firefox;
pub mod site;
pub mod steps;

use anyhow::{Context, Result};
use firefox::Firefox;
use std::path::PathBuf;
use steps::Tabs;

pub struct Run {
    pub firefox: Firefox,
    pub tabs: Tabs,
    _site: site::Site,
}

impl Run {
    pub async fn start(test: &str, maker: &str, esplora: &str, monerod: &str) -> Result<Self> {
        let output = output_directory(test)?;
        let build = empty_directory(repository_root().join("target/moksha-e2e-build").join(test))?;
        let sync_server = site::sync_server(&output).await?;
        let site = site::Site::build(maker, &sync_server, &build).await?;
        let firefox = Firefox::start(&site.extension, &output).await?;

        let tabs = steps::connect(&firefox, &site.url).await?;
        steps::use_backends(&firefox, &tabs, esplora, monerod).await?;

        Ok(Run {
            firefox,
            tabs,
            _site: site,
        })
    }
}

pub fn repository_root() -> PathBuf {
    PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."))
}

pub fn output_directory(test: &str) -> Result<PathBuf> {
    empty_directory(repository_root().join("target/moksha-e2e").join(test))
}

fn empty_directory(directory: PathBuf) -> Result<PathBuf> {
    if directory.exists() {
        std::fs::remove_dir_all(&directory)
            .with_context(|| format!("Could not empty {}", directory.display()))?;
    }
    std::fs::create_dir_all(&directory)
        .with_context(|| format!("Could not create {}", directory.display()))?;

    directory
        .canonicalize()
        .with_context(|| format!("Could not resolve {}", directory.display()))
}

fn free_port() -> Result<u16> {
    Ok(std::net::TcpListener::bind(("127.0.0.1", 0))
        .context("Could not reserve a loopback port")?
        .local_addr()
        .context("The reserved port has no address")?
        .port())
}
