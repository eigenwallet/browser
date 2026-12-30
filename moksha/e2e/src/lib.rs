pub mod browser;
pub mod chain;
mod chrome;
pub mod docker;
pub mod firefox;
pub mod proxy;
pub mod site;
pub mod steps;
pub mod storage;

pub use browser::BrowserPeer;
pub use chain::{BitcoinBackend, MoneroBackend, SignedTx};
pub use moksha_e2e_wire::{Command, CommandResult, DocumentSnapshot, Durability, ErrorInfo};
pub use proxy::{Fault, HttpProxy, Matcher, RequestRecord, Rule};
pub use storage::{
    BridgeError, BridgeErrorKind, BridgeTelemetry, LastWriteStatus, PageStorage, StorageCall,
    StorageFault, StorageMatcher, StorageOperation, StorageRule,
};

use anyhow::{Context, Result};
use firefox::Firefox;
use std::path::PathBuf;
use steps::Tabs;
use swap_test_harness::browser::Browser;
use swap_test_harness::{TestContext, alice};

pub struct Run {
    pub firefox: Firefox,
    pub tabs: Tabs,
    output: PathBuf,
    site: site::Site,
}

impl Run {
    pub async fn start(test: &str, maker: &str, esplora: &str, monerod: &str) -> Result<Self> {
        let (site, output) = build(test, maker, site::LoopbackAccess::BuiltIn).await?;
        Self::open(site, output, esplora, monerod).await
    }

    pub async fn start_without_site_access(
        test: &str,
        maker: &str,
        esplora: &str,
        monerod: &str,
    ) -> Result<Self> {
        let (site, output) = build(test, maker, site::LoopbackAccess::Granted).await?;
        let firefox = Firefox::start(&site.extension, &output).await?;

        firefox.navigate(&site.url).await?;
        let site_tab = firefox.current_tab().await?;
        firefox.screenshot("site-opened").await?;
        let wallet = steps::open_wallet_page(&firefox).await?;
        firefox.screenshot("wallet-opened").await?;
        let tabs = Tabs {
            site: site_tab,
            wallet,
        };
        steps::use_backends(&firefox, &tabs, esplora, monerod).await?;

        Ok(Run {
            firefox,
            tabs,
            output,
            site,
        })
    }

    pub async fn new_browser(self, esplora: &str, monerod: &str) -> Result<Self> {
        let Run {
            firefox,
            output,
            site,
            ..
        } = self;
        firefox.stop().context("Could not stop the first Firefox")?;

        let output = empty_directory(output.join("second-browser"))?;
        Self::open(site, output, esplora, monerod).await
    }

    async fn open(site: site::Site, output: PathBuf, esplora: &str, monerod: &str) -> Result<Self> {
        let firefox = Firefox::start(&site.extension, &output).await?;

        let tabs = steps::connect(&firefox, &site.url).await?;
        steps::use_backends(&firefox, &tabs, esplora, monerod).await?;

        Ok(Run {
            firefox,
            tabs,
            output,
            site,
        })
    }

    pub async fn restart_browser(&mut self) -> Result<()> {
        self.tabs = steps::restart_browser(&mut self.firefox, &self.site.url).await?;
        Ok(())
    }

    pub async fn quit_browser(&mut self) -> Result<()> {
        self.firefox.screenshot("before-quit").await?;
        self.firefox.quit().await
    }

    pub async fn reopen_browser(&mut self) -> Result<()> {
        self.firefox.reopen().await?;
        self.tabs = steps::reopen_site_and_wallet(&self.firefox, &self.site.url).await?;
        Ok(())
    }

    pub async fn deposit(
        &self,
        ctx: &TestContext,
        btc: bitcoin::Amount,
        funding: bitcoin::Amount,
    ) -> Result<String> {
        let monero_address = ctx.bob_monero_receive_address().await;
        let deposit = steps::request_swap(&self.firefox, &self.tabs, btc, &monero_address).await?;
        ctx.fund_bitcoin(&deposit, funding)
            .await
            .context("Could not fund the deposit address")?;
        steps::sync_deposit(&self.firefox).await?;

        Ok(deposit)
    }

    pub async fn open_second_browser(
        &self,
        name: &str,
        esplora: &str,
        monerod: &str,
    ) -> Result<(Firefox, Tabs)> {
        let output = empty_directory(self.firefox.output().join(name))?;
        let firefox = Firefox::start(&self.site.extension, &output).await?;

        let tabs = steps::connect(&firefox, &self.site.url).await?;
        steps::use_backends(&firefox, &tabs, esplora, monerod).await?;

        Ok((firefox, tabs))
    }

    pub async fn approve_offer(&self, ctx: &mut TestContext) -> Result<alice::Swap> {
        steps::wait_for_offer(&self.firefox).await?;
        steps::approve_lock(&self.firefox, &self.tabs).await?;

        Ok(ctx.alice_next_swap().await)
    }
}

async fn build(
    test: &str,
    maker: &str,
    loopback: site::LoopbackAccess,
) -> Result<(site::Site, PathBuf)> {
    let output = output_directory(test)?;
    let build = empty_directory(
        repository_root()
            .join("target/moksha-e2e-build")
            .join(run_name(test)?),
    )?;
    let sync_server = site::sync_server(&output).await?;
    let site = site::Site::build(maker, &sync_server, &build, loopback).await?;
    Ok((site, output))
}

pub fn repository_root() -> PathBuf {
    PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."))
}

pub fn output_directory(test: &str) -> Result<PathBuf> {
    empty_directory(
        repository_root()
            .join("target/moksha-e2e")
            .join(run_name(test)?),
    )
}

fn run_name(test: &str) -> Result<String> {
    Ok(match Browser::from_env()? {
        Browser::Firefox => test.to_owned(),
        Browser::Chrome => format!("{test}-chrome"),
    })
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
