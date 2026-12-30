use anyhow::{Context, Result, ensure};
use serde_json::json;
use std::path::{Path, PathBuf};
use std::time::Duration;
use swap_test_harness::browser::Browser;

#[derive(Clone, Copy)]
pub enum LoopbackAccess {
    BuiltIn,
    Granted,
}

pub struct Site {
    pub url: String,
    pub extension: PathBuf,
    _server: tokio::process::Child,
}

impl Site {
    pub async fn build(
        maker: &str,
        sync_server: &str,
        directory: &Path,
        loopback: LoopbackAccess,
    ) -> Result<Self> {
        let root = crate::repository_root();
        let port = crate::free_port()?;
        let url = format!("http://127.0.0.1:{port}/");
        let commit = source_commit(&root).await?;

        let mut build = tokio::process::Command::new(root.join("moksha/web/build-release.sh"));
        if let LoopbackAccess::Granted = loopback {
            build.env("MOKSHA_EXTENSION_DEV_GRANT_SITE", "1");
        }
        let browser = Browser::from_env()?;
        if browser == Browser::Chrome {
            build.env("MOKSHA_CHROME", "1");
        }
        let status = build
            .env("VITE_GIT_COMMIT", &commit)
            .env("MOKSHA_E2E", "1")
            .env("MOKSHA_E2E_BUILD_DIR", directory)
            .env("MOKSHA_EXTENSION_DEV", "1")
            .env("VITE_SITE_URL", &url)
            .env(
                "VITE_SITE_MAKER",
                json!({ "label": "Harness maker", "address": maker }).to_string(),
            )
            .env("VITE_TESTNET_SYNC_SERVER_URLS", sync_server)
            .env_remove("VITE_NETWORK")
            .env_remove("VITE_MAKER_ADDRESS")
            .env_remove("VITE_BASE")
            .status()
            .await
            .context("Could not run build-release.sh")?;
        ensure!(
            status.success(),
            "build-release.sh failed ({status}). Has `just moksha test e2e-engine` been run?"
        );

        let server = tokio::process::Command::new("python3")
            .args([
                "-m",
                "http.server",
                &port.to_string(),
                "--bind",
                "127.0.0.1",
            ])
            .arg("--directory")
            .arg(directory.join("moksha-site-e2e"))
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .context("Could not start the site's file server")?;

        wait_until_served(&url).await?;

        Ok(Site {
            url,
            extension: directory
                .join(format!("moksha-{}-e2e", browser.name()))
                .canonicalize()
                .context("The extension build is missing")?,
            _server: server,
        })
    }
}

async fn source_commit(root: &Path) -> Result<String> {
    let output = tokio::process::Command::new("git")
        .arg("-C")
        .arg(root)
        .args(["rev-parse", "HEAD"])
        .output()
        .await
        .context("Could not run git rev-parse")?;
    ensure!(output.status.success(), "git rev-parse HEAD failed");
    Ok(String::from_utf8(output.stdout)
        .context("git printed a commit that is not UTF-8")?
        .trim()
        .to_owned())
}

async fn wait_until_served(url: &str) -> Result<()> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
    loop {
        if reqwest::get(url)
            .await
            .is_ok_and(|response| response.status().is_success())
        {
            return Ok(());
        }

        ensure!(
            tokio::time::Instant::now() < deadline,
            "The site at {url} did not come up within 30 seconds"
        );
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

pub async fn sync_server(directory: &Path) -> Result<String> {
    let database = directory.join("sync.sqlite3");
    let database = database
        .to_str()
        .context("The sync database path is not valid UTF-8")?;
    let state = moksha_sync_server::open_database(
        database,
        moksha_sync_server::Whitelist::Bypassed,
        moksha_sync_server::DEFAULT_MAX_PEER_BYTES,
    )
    .await?;

    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .context("Could not bind the sync server")?;
    let address = listener
        .local_addr()
        .context("The sync server has no address")?;

    tokio::spawn(async move {
        if let Err(error) = axum::serve(listener, moksha_sync_server::app(state)).await {
            tracing::error!(%error, "The sync server stopped");
        }
    });

    Ok(format!("http://{address}/"))
}
