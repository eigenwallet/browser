use crate::firefox::{Firefox, POLL};
use anyhow::{Context, Result, bail, ensure};
use futures::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::time::Duration;
use tokio_tungstenite::tungstenite::Message;

const ANSWER: Duration = Duration::from_secs(30);

const DIALOG: Duration = Duration::from_secs(2);

const ENGINE_RESTART: Duration = Duration::from_secs(60);

pub(crate) fn capabilities(profile: &str, downloads: &str) -> Value {
    json!({ "capabilities": { "alwaysMatch": {
        "browserName": "chrome",
        "goog:chromeOptions": {
            "binary": "/opt/chrome/chrome",
            "args": [
                format!("--user-data-dir={profile}"),
                "--load-extension=/extension",
                "--enable-unsafe-extension-debugging",
                "--no-sandbox",
                "--no-first-run",
                "--enable-logging=stderr",
            ],
            "excludeSwitches": [
                "disable-background-timer-throttling",
                "disable-backgrounding-occluded-windows",
                "disable-hang-monitor",
                "disable-popup-blocking",
            ],
            "enableExtensionTargets": true,
            "prefs": {
                "download.default_directory": downloads,
                "download.prompt_for_download": false,
            },
        },
    } } })
}

impl Firefox {
    async fn devtools(&self, method: &str, params: Value) -> Result<Value> {
        self.devtools_in(None, method, params).await
    }

    async fn devtools_in(
        &self,
        target: Option<&str>,
        method: &str,
        params: Value,
    ) -> Result<Value> {
        tokio::time::timeout(ANSWER, async {
            let version: Value = reqwest::get(format!("http://{}/json/version", self.debugger))
                .await?
                .json()
                .await?;
            let url = version["webSocketDebuggerUrl"]
                .as_str()
                .context("Chrome gave no DevTools address")?;
            let (mut socket, _) = tokio_tungstenite::connect_async(url).await?;

            let mut call = async |message: Value| -> Result<Value> {
                socket.send(Message::text(message.to_string())).await?;
                while let Some(answer) = socket.next().await {
                    let answer: Value = match answer? {
                        Message::Text(text) => serde_json::from_str(&text)?,
                        _ => continue,
                    };
                    if answer["id"] != message["id"] {
                        if answer["method"] == "Inspector.targetCrashed"
                            || answer["method"] == "Target.detachedFromTarget"
                        {
                            return Ok(Value::Null);
                        }
                        continue;
                    }
                    ensure!(answer["error"].is_null(), "{}", answer["error"]);
                    return Ok(answer["result"].clone());
                }
                bail!("Chrome closed the DevTools connection")
            };

            let mut message = json!({ "id": 2, "method": method, "params": params });
            if let Some(target) = target {
                let attached = call(json!({
                    "id": 1,
                    "method": "Target.attachToTarget",
                    "params": { "targetId": target, "flatten": true },
                }))
                .await?;
                message["sessionId"] = attached["sessionId"].clone();
            }
            call(message).await
        })
        .await
        .with_context(|| format!("Chrome did not answer {method}"))?
        .with_context(|| format!("Chrome refused {method}"))
    }

    async fn target(&self, kind: &str, marker: &str) -> Result<Option<String>> {
        let targets = self
            .devtools("Target.getTargets", json!({ "filter": [{ "type": kind }] }))
            .await?;
        Ok(targets["targetInfos"]
            .as_array()
            .context("Chrome listed no targets")?
            .iter()
            .find(|target| {
                target["url"]
                    .as_str()
                    .is_some_and(|url| url.contains(marker))
            })
            .and_then(|target| target["targetId"].as_str())
            .map(str::to_owned))
    }

    pub(crate) async fn load_chrome_extension(&self) -> Result<String> {
        let loaded = self
            .devtools("Extensions.loadUnpacked", json!({ "path": "/extension" }))
            .await?;
        Ok(loaded["id"]
            .as_str()
            .context("Chrome returned no id for the extension")?
            .to_owned())
    }

    pub(crate) async fn chrome_extension(&self) -> Result<String> {
        let loaded = self.devtools("Extensions.getExtensions", json!({})).await?;
        Ok(loaded["extensions"]
            .as_array()
            .and_then(|extensions| extensions.iter().find(|one| one["path"] == "/extension"))
            .and_then(|extension| extension["id"].as_str())
            .context("Chrome did not load the extension")?
            .to_owned())
    }

    pub(crate) async fn trigger_chrome_action(&self) -> Result<()> {
        let url = self.url().await?;
        let tab = self
            .target("tab", &url)
            .await?
            .with_context(|| format!("Chrome has no tab at {url}"))?;
        self.devtools(
            "Extensions.triggerAction",
            json!({ "id": self.extension, "targetId": tab }),
        )
        .await?;
        Ok(())
    }

    pub(crate) async fn allow_chrome_permission(&self, timeout: Duration) -> Result<()> {
        let hosts = || {
            self.script(
                "return chrome.permissions.getAll().then(({ origins }) => origins.length);",
                json!([]),
            )
        };
        let before = hosts().await?;
        let deadline = tokio::time::Instant::now() + timeout;
        while tokio::time::Instant::now() < deadline {
            tokio::time::sleep(DIALOG).await;
            self.docker_exec("xdotool key Tab Return").await?;
            tokio::time::sleep(POLL).await;
            if hosts().await? != before {
                return Ok(());
            }
        }
        self.screenshot("timeout").await?;
        bail!("Chrome gave the extension no permission within {timeout:?}")
    }

    pub async fn stop_service_worker(&self) -> Result<()> {
        let worker = self
            .target("service_worker", &self.extension)
            .await?
            .context("The service worker does not run")?;
        self.devtools("Target.closeTarget", json!({ "targetId": worker }))
            .await?;
        Ok(())
    }

    pub async fn crash_engine_process(&self) -> Result<()> {
        let frame = self
            .target("iframe", "/engine-frame.html")
            .await?
            .context("The engine frame does not run")?;
        self.devtools_in(Some(&frame), "Page.crash", json!({}))
            .await?;

        let deadline = tokio::time::Instant::now() + ENGINE_RESTART;
        while tokio::time::Instant::now() < deadline {
            tokio::time::sleep(POLL).await;
            let next = self.target("iframe", "/engine-frame.html").await?;
            if next.is_some_and(|next| next != frame) {
                return Ok(());
            }
        }
        bail!("The engine frame did not start again within {ENGINE_RESTART:?}")
    }
}
