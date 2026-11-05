use anyhow::{Context, Result, ensure};
use std::path::Path;
use std::process::Stdio;

pub struct FirefoxContainer {
    name: String,
    webdriver_url: String,
}

impl FirefoxContainer {
    pub async fn start(prefix: &str, docker_run_args: &[&str]) -> Result<Self> {
        let script = repository().join("moksha/e2e/firefox/start");
        let output = tokio::process::Command::new(&script)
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
            .context("The Firefox start script printed no UTF-8")?;
        let (name, webdriver_url) = started.trim().split_once(' ').with_context(|| {
            format!("Unexpected output from the Firefox start script: {started}")
        })?;

        Ok(FirefoxContainer {
            name: name.to_owned(),
            webdriver_url: webdriver_url.to_owned(),
        })
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    pub fn webdriver_url(&self) -> &str {
        &self.webdriver_url
    }
}

impl Drop for FirefoxContainer {
    fn drop(&mut self) {
        let stopped = std::process::Command::new("docker")
            .args(["stop", "--time", "20", &self.name])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        if !stopped.is_ok_and(|status| status.success()) {
            tracing::warn!(container = %self.name, "Could not stop the Firefox container");
        }
    }
}

pub(crate) fn repository() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("the harness crate to have a parent directory")
}
