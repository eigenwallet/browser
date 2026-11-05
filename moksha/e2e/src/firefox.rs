use anyhow::{Context, Result, bail};
use base64::Engine;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;
use swap_test_harness::firefox::FirefoxContainer;

const WIDTH: u32 = 1440;
const HEIGHT: u32 = 1050;

const POLL: Duration = Duration::from_millis(250);

const ELEMENT: &str = "element-6066-11e4-a52e-4f735466cecf";

pub struct Firefox {
    container: FirefoxContainer,
    output: PathBuf,
    webdriver: String,
    session: String,
    client: reqwest::Client,
    screenshots: AtomicUsize,
}

impl Firefox {
    pub async fn start(extension: &Path, output: &Path) -> Result<Self> {
        let screen_size = format!("SCREEN_SIZE={WIDTH}x{HEIGHT}");
        let output_volume = format!("{}:/output", path(output)?);
        let extension_volume = format!("{}:/extension:ro", path(extension)?);
        let container = FirefoxContainer::start(
            "moksha-e2e-firefox",
            &[
                "--env",
                &screen_size,
                "--env",
                "RECORD=1",
                "--volume",
                &output_volume,
                "--volume",
                &extension_volume,
            ],
        )
        .await
        .context("Could not start the Firefox container")?;

        let mut firefox = Firefox {
            webdriver: container.webdriver_url().to_owned(),
            container,
            output: output.to_owned(),
            session: String::new(),
            client: reqwest::Client::new(),
            screenshots: AtomicUsize::new(0),
        };

        firefox.session = firefox
            .request(
                reqwest::Method::POST,
                "/session",
                Some(json!({ "capabilities": { "alwaysMatch": {
                    "browserName": "firefox",
                    "moz:firefoxOptions": { "prefs": {
                        "focusmanager.testmode": true,
                        "dom.storageManager.prompt.testing": true,
                        "dom.storageManager.prompt.testing.allow": true,
                        "devtools.console.stdout.content": true,
                        "devtools.console.stdout.chrome": true,
                    } },
                } } })),
            )
            .await
            .context("Could not open a Firefox session")?["sessionId"]
            .as_str()
            .context("geckodriver answered without a session id")?
            .to_owned();

        firefox
            .command(
                reqwest::Method::POST,
                "/window/rect",
                json!({ "x": 0, "y": 0, "width": WIDTH, "height": HEIGHT }),
            )
            .await
            .context("Could not size the Firefox window")?;
        firefox
            .command(
                reqwest::Method::POST,
                "/moz/addon/install",
                json!({ "path": "/extension", "temporary": true }),
            )
            .await
            .context("Could not install the extension")?;

        Ok(firefox)
    }

    async fn request(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<Value> {
        let mut request = self
            .client
            .request(method, format!("{}{path}", self.webdriver));
        if let Some(body) = body {
            request = request.json(&body);
        }

        let response = request
            .send()
            .await
            .with_context(|| format!("Could not reach geckodriver for {path}"))?;
        let status = response.status();
        let mut body: Value = response.json().await.with_context(|| {
            format!("geckodriver answered {path} with something other than JSON")
        })?;

        if !status.is_success() {
            bail!(
                "geckodriver refused {path} ({status}): {} {}",
                body["value"]["error"],
                body["value"]["message"]
            );
        }

        Ok(body["value"].take())
    }

    async fn command(&self, method: reqwest::Method, path: &str, body: Value) -> Result<Value> {
        self.request(
            method,
            &format!("/session/{}{path}", self.session),
            Some(body),
        )
        .await
    }

    async fn get(&self, path: &str) -> Result<Value> {
        self.request(
            reqwest::Method::GET,
            &format!("/session/{}{path}", self.session),
            None,
        )
        .await
    }

    pub async fn navigate(&self, url: &str) -> Result<()> {
        self.command(reqwest::Method::POST, "/url", json!({ "url": url }))
            .await
            .with_context(|| format!("Could not open {url}"))?;
        Ok(())
    }

    pub async fn script(&self, script: &str, args: Value) -> Result<Value> {
        self.command(
            reqwest::Method::POST,
            "/execute/sync",
            json!({ "script": script, "args": args }),
        )
        .await
    }

    pub async fn current_tab(&self) -> Result<String> {
        Ok(self
            .get("/window")
            .await?
            .as_str()
            .context("geckodriver returned a non-string tab handle")?
            .to_owned())
    }

    pub async fn close_tab(&self) -> Result<()> {
        self.request(
            reqwest::Method::DELETE,
            &format!("/session/{}/window", self.session),
            None,
        )
        .await
        .context("Could not close the tab")?;
        Ok(())
    }

    pub async fn switch_to(&self, handle: &str) -> Result<()> {
        self.command(
            reqwest::Method::POST,
            "/window",
            json!({ "handle": handle }),
        )
        .await
        .context("Could not switch tabs")?;
        Ok(())
    }

    pub async fn find_tab(&self, marker: &str) -> Result<Option<String>> {
        let handles = self.get("/window/handles").await?;
        let handles = handles
            .as_array()
            .context("geckodriver listed the tabs as something other than an array")?;

        for handle in handles {
            let handle = handle.as_str().context("A tab handle is not a string")?;
            self.switch_to(handle).await?;
            let url = self.get("/url").await?;
            if url.as_str().is_some_and(|url| url.contains(marker)) {
                return Ok(Some(handle.to_owned()));
            }
        }

        Ok(None)
    }

    pub async fn screenshot(&self, name: &str) -> Result<()> {
        let png = self.get("/screenshot").await?;
        let png = base64::engine::general_purpose::STANDARD
            .decode(png.as_str().context("The screenshot is not a string")?)
            .context("The screenshot is not base64")?;
        let number = self.screenshots.fetch_add(1, Ordering::SeqCst);
        let file = self.output.join(format!("{number:02}-{name}.png"));
        tokio::fs::write(&file, png)
            .await
            .with_context(|| format!("Could not write {}", file.display()))
    }

    async fn save_page_text(&self) -> Result<()> {
        let text = self
            .script("return document.body.textContent;", json!([]))
            .await?;
        let file = self.output.join("timeout.txt");
        tokio::fs::write(
            &file,
            text.as_str().context("The page text is not a string")?,
        )
        .await
        .with_context(|| format!("Could not write {}", file.display()))
    }

    pub async fn wait_until(
        &self,
        what: &str,
        timeout: Duration,
        script: &str,
        args: Value,
    ) -> Result<Value> {
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            let value = self.script(script, args.clone()).await?;
            if !matches!(value, Value::Null | Value::Bool(false)) {
                return Ok(value);
            }

            if tokio::time::Instant::now() >= deadline {
                self.screenshot("timeout").await?;
                self.save_page_text().await?;
                bail!("Timed out after {timeout:?} waiting for {what}");
            }
            tokio::time::sleep(POLL).await;
        }
    }

    pub async fn click(&self, test_id: &str, timeout: Duration) -> Result<()> {
        self.wait_until(
            &format!("{test_id} to be clickable"),
            timeout,
            "const element = document.querySelector(`[data-testid=\"${arguments[0]}\"]`);
             if (!element || element.disabled) return false;
             element.click();
             return true;",
            json!([test_id]),
        )
        .await?;
        Ok(())
    }

    pub async fn press(&self, test_id: &str, timeout: Duration) -> Result<()> {
        self.wait_until(
            &format!("{test_id} to be pressable"),
            timeout,
            "const element = document.querySelector(`[data-testid=\"${arguments[0]}\"]`);
             return !!element && !element.disabled;",
            json!([test_id]),
        )
        .await?;

        let element = self
            .command(
                reqwest::Method::POST,
                "/element",
                json!({ "using": "css selector", "value": format!("[data-testid=\"{test_id}\"]") }),
            )
            .await
            .with_context(|| format!("Could not find {test_id}"))?;
        let element = element[ELEMENT]
            .as_str()
            .with_context(|| format!("geckodriver returned no element reference for {test_id}"))?;
        self.command(
            reqwest::Method::POST,
            &format!("/element/{element}/click"),
            json!({}),
        )
        .await
        .with_context(|| format!("Could not press {test_id}"))?;
        Ok(())
    }

    pub async fn fill(&self, test_id: &str, value: &str, timeout: Duration) -> Result<()> {
        self.wait_until(
            &format!("{test_id} to be fillable"),
            timeout,
            "const element = document.querySelector(`[data-testid=\"${arguments[0]}\"]`);
             if (!element || element.disabled) return false;
             const prototype = element instanceof HTMLTextAreaElement
                 ? HTMLTextAreaElement.prototype
                 : HTMLInputElement.prototype;
             Object.getOwnPropertyDescriptor(prototype, 'value').set.call(element, arguments[1]);
             element.dispatchEvent(new Event('input', { bubbles: true }));
             return true;",
            json!([test_id, value]),
        )
        .await?;
        Ok(())
    }

    pub async fn text(&self, test_id: &str, timeout: Duration) -> Result<String> {
        let text = self
            .wait_until(
                &format!("{test_id} to show text"),
                timeout,
                "const element = document.querySelector(`[data-testid=\"${arguments[0]}\"]`);
                 return element?.innerText.trim() || false;",
                json!([test_id]),
            )
            .await?;
        Ok(text
            .as_str()
            .context("innerText is not a string")?
            .to_owned())
    }

    pub async fn present(&self, test_id: &str) -> Result<bool> {
        let present = self
            .script(
                "return !!document.querySelector(`[data-testid=\"${arguments[0]}\"]`);",
                json!([test_id]),
            )
            .await?;
        present
            .as_bool()
            .context("The presence check returned a non-boolean")
    }
}

impl Drop for Firefox {
    fn drop(&mut self) {
        match std::fs::File::create(self.output.join("firefox.log")) {
            Ok(log) => {
                let logged = log.try_clone().and_then(|stderr| {
                    std::process::Command::new("docker")
                        .args(["logs", self.container.name()])
                        .stdout(log)
                        .stderr(stderr)
                        .status()
                });
                if let Err(error) = logged {
                    tracing::warn!(%error, "Could not save Firefox's console");
                }
            }
            Err(error) => tracing::warn!(%error, "Could not create firefox.log"),
        }

    }
}

fn path(path: &Path) -> Result<&str> {
    path.to_str()
        .with_context(|| format!("{} is not valid UTF-8", path.display()))
}
