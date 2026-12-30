use anyhow::{Context, Result, bail, ensure};
use std::path::Path;
use std::process::Stdio;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Browser {
    Firefox,
    Chrome,
}

pub struct BrowserContainer {
    pub browser: Browser,
    name: String,
    webdriver_url: String,
}

impl Browser {
    pub fn from_env() -> Result<Self> {
        match std::env::var("MOKSHA_TEST_BROWSER").as_deref() {
            Err(std::env::VarError::NotPresent) | Ok("firefox") => Ok(Browser::Firefox),
            Ok("chrome") => Ok(Browser::Chrome),
            Err(err) => bail!("Invalid MOKSHA_TEST_BROWSER: {err}"),
            Ok(other) => bail!("MOKSHA_TEST_BROWSER is {other:?}, not firefox or chrome"),
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Browser::Firefox => "firefox",
            Browser::Chrome => "chrome",
        }
    }

    pub async fn start(self, prefix: &str, docker_run_args: &[&str]) -> Result<BrowserContainer> {
        let script = repository().join("moksha/e2e/browser/start");
        let output = tokio::process::Command::new(&script)
            .arg(self.name())
            .arg(prefix)
            .args(docker_run_args)
            .stderr(Stdio::piped())
            .output()
            .await
            .with_context(|| format!("Could not run {}", script.display()))?;
        ensure!(
            output.status.success(),
            "{} failed: {}",
            script.display(),
            String::from_utf8_lossy(&output.stderr).trim()
        );

        let started = String::from_utf8(output.stdout)
            .context("The browser start script printed no UTF-8")?;
        let (name, webdriver_url) = started.trim().split_once(' ').with_context(|| {
            format!("Unexpected output from the browser start script: {started}")
        })?;

        Ok(BrowserContainer {
            browser: self,
            name: name.to_owned(),
            webdriver_url: webdriver_url.to_owned(),
        })
    }
}

impl BrowserContainer {
    pub fn name(&self) -> &str {
        &self.name
    }

    pub fn webdriver_url(&self) -> &str {
        &self.webdriver_url
    }
}

impl Drop for BrowserContainer {
    fn drop(&mut self) {
        let stopped = std::process::Command::new("docker")
            .args(["stop", "--time", "20", &self.name])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        if !stopped.is_ok_and(|status| status.success()) {
            tracing::warn!(container = %self.name, "Could not stop the browser container");
        }
    }
}

pub(crate) fn repository() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("the harness crate to have a parent directory")
}
