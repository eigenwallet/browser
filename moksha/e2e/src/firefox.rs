use anyhow::{Context, Result, bail, ensure};
use base64::Engine;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;
use swap_test_harness::browser::{Browser, BrowserContainer};

const WIDTH: u32 = 1440;
const HEIGHT: u32 = 1050;

const PROFILE: &str = "/tmp/moksha-profile";

const QUIT: Duration = Duration::from_secs(30);

pub(crate) const POLL: Duration = Duration::from_millis(250);

const DOWNLOADS: &str = "downloads";

const ENABLED: &str = "!(element.disabled || element.getAttribute('aria-disabled') === 'true')";

const ELEMENT: &str = "element-6066-11e4-a52e-4f735466cecf";
const SHADOW: &str = "shadow-6066-11e4-a52e-4f735466cecf";

pub struct Firefox {
    container: BrowserContainer,
    output: PathBuf,
    webdriver: String,
    session: String,
    client: reqwest::Client,
    screenshots: AtomicUsize,
    pub(crate) extension: String,
    pub(crate) debugger: String,
}

impl Firefox {
    pub async fn start(extension: &Path, output: &Path) -> Result<Self> {
        let downloads = output.join(DOWNLOADS);
        std::fs::create_dir_all(&downloads)
            .with_context(|| format!("Could not create {}", downloads.display()))?;
        let screen_size = format!("SCREEN_SIZE={WIDTH}x{HEIGHT}");
        let output_volume = format!("{}:/output:z", path(output)?);
        let extension_volume = format!("{}:/extension:ro,z", path(extension)?);
        let container = Browser::from_env()?
            .start(
                "moksha-e2e",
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
            .context("Could not start the browser container")?;

        let mut firefox = Firefox {
            webdriver: container.webdriver_url().to_owned(),
            container,
            output: output.to_owned(),
            session: String::new(),
            client: reqwest::Client::new(),
            screenshots: AtomicUsize::new(0),
            extension: String::new(),
            debugger: String::new(),
        };

        let created = tokio::process::Command::new("docker")
            .args(["exec", firefox.container.name(), "mkdir", PROFILE])
            .status()
            .await
            .context("Could not run docker exec")?;
        ensure!(created.success(), "Could not create the Firefox profile");

        firefox.open().await?;
        Ok(firefox)
    }

    pub async fn restart(&mut self) -> Result<()> {
        self.quit().await?;
        self.reopen().await
    }

    pub async fn quit(&mut self) -> Result<()> {
        ensure!(!self.session.is_empty(), "No Firefox is open to quit");
        let session = std::mem::take(&mut self.session);
        self.request(
            reqwest::Method::DELETE,
            &format!("/session/{session}"),
            None,
        )
        .await
        .context("Could not quit Firefox")?;
        self.wait_until_quit().await
    }

    pub async fn reopen(&mut self) -> Result<()> {
        ensure!(
            self.session.is_empty(),
            "A Firefox is already open; quit it first"
        );
        self.open().await
    }

    async fn wait_until_quit(&self) -> Result<()> {
        let deadline = tokio::time::Instant::now() + QUIT;
        loop {
            if self.firefox_processes().await? == 0 {
                return Ok(());
            }

            ensure!(
                tokio::time::Instant::now() < deadline,
                "Firefox processes were still running {QUIT:?} after Firefox quit"
            );
            tokio::time::sleep(POLL).await;
        }
    }

    async fn firefox_processes(&self) -> Result<u32> {
        let directory = match self.container.browser {
            Browser::Firefox => "/usr/lib/firefox-esr",
            Browser::Chrome => "/opt/chrome",
        };
        self.docker_exec(&format!(
            r#"readlink /proc/self/exe >/dev/null
               count=0
               for process in /proc/[0-9]*; do
                   exe=$(readlink "$process/exe" 2>/dev/null) || continue
                   case $exe in {directory}/*) count=$((count + 1)) ;; esac
               done
               echo "$count""#
        ))
        .await
        .context("Could not list the browser processes")?
        .trim()
        .parse()
        .context("The browser process count is not a number")
    }

    pub(crate) async fn docker_exec(&self, script: &str) -> Result<String> {
        let output = tokio::process::Command::new("docker")
            .args(["exec", self.container.name(), "sh", "-ec"])
            .arg(format!(
                "export DISPLAY=:{}\n{script}",
                self.webdriver.rsplit(':').next().unwrap_or_default()
            ))
            .output()
            .await
            .context("Could not run docker exec")?;
        ensure!(
            output.status.success(),
            "docker exec failed ({}): {}",
            output.status,
            String::from_utf8_lossy(&output.stderr).trim()
        );
        String::from_utf8(output.stdout).context("docker exec printed no UTF-8")
    }

    async fn open(&mut self) -> Result<()> {
        if self.container.browser == Browser::Chrome {
            return self.open_chrome().await;
        }

        self.session = self
            .request(
                reqwest::Method::POST,
                "/session",
                Some(json!({ "capabilities": { "alwaysMatch": {
                    "browserName": "firefox",
                    "moz:firefoxOptions": {
                        "args": ["-profile", PROFILE, "-remote-allow-system-access"],
                        "prefs": {
                            "focusmanager.testmode": true,
                            "dom.storageManager.prompt.testing": true,
                            "dom.storageManager.prompt.testing.allow": true,
                            "devtools.console.stdout.content": true,
                            "devtools.console.stdout.chrome": true,
                            "extensions.webextensions.keepUuidOnUninstall": true,
                            "extensions.webextensions.keepStorageOnUninstall": true,
                            "browser.download.folderList": 2,
                            "browser.download.dir": format!("/output/{DOWNLOADS}"),
                            "browser.download.useDownloadDir": true,
                            "browser.download.always_ask_before_handling_new_types": false,
                            "browser.download.alwaysOpenPanel": false,
                        },
                    },
                } } })),
            )
            .await
            .context("Could not open a Firefox session")?["sessionId"]
            .as_str()
            .context("geckodriver answered without a session id")?
            .to_owned();

        self.size_window().await?;
        self.extension = self
            .command(
                reqwest::Method::POST,
                "/moz/addon/install",
                json!({ "path": "/extension", "temporary": true }),
            )
            .await
            .context("Could not install the extension")?
            .as_str()
            .context("geckodriver returned no id for the installed extension")?
            .to_owned();

        Ok(())
    }

    async fn open_chrome(&mut self) -> Result<()> {
        let opened = self
            .request(
                reqwest::Method::POST,
                "/session",
                Some(crate::chrome::capabilities(
                    PROFILE,
                    &format!("/output/{DOWNLOADS}"),
                )),
            )
            .await
            .context("Could not open a Chrome session")?;
        self.session = opened["sessionId"]
            .as_str()
            .context("chromedriver answered without a session id")?
            .to_owned();
        self.debugger = opened["capabilities"]["goog:chromeOptions"]["debuggerAddress"]
            .as_str()
            .context("chromedriver gave no DevTools address")?
            .to_owned();
        self.size_window().await?;
        self.extension = self.chrome_extension().await?;
        let tab = self.current_tab().await?;
        self.switch_to(&tab).await
    }

    async fn size_window(&self) -> Result<()> {
        self.command(
            reqwest::Method::POST,
            "/window/rect",
            json!({ "x": 0, "y": 0, "width": WIDTH, "height": HEIGHT }),
        )
        .await
        .context("Could not size the browser window")?;
        Ok(())
    }

    async fn chrome(&self, script: &str, args: Value) -> Result<Value> {
        self.command(
            reqwest::Method::POST,
            "/moz/context",
            json!({ "context": "chrome" }),
        )
        .await
        .context("Could not switch to Firefox's own window")?;
        let ran = self
            .command(
                reqwest::Method::POST,
                "/execute/async",
                json!({ "script": script, "args": args }),
            )
            .await;
        self.command(
            reqwest::Method::POST,
            "/moz/context",
            json!({ "context": "content" }),
        )
        .await
        .context("Could not switch back to the pages")?;
        ran
    }

    pub async fn press_toolbar_button(&self) -> Result<()> {
        if self.container.browser == Browser::Chrome {
            return self.trigger_chrome_action().await;
        }

        let pressed = self
            .chrome(
                "const [id, done] = arguments;
                 const window = Services.wm.getMostRecentWindow('navigator:browser');
                 const { ExtensionParent } = ChromeUtils.importESModule(
                     'resource://gre/modules/ExtensionParent.sys.mjs');
                 const extension = WebExtensionPolicy.getByID(id).extension;
                 // The action may answer with a promise or with nothing.
                 Promise.resolve()
                     .then(() => ExtensionParent.apiManager.global
                         .browserActionFor(extension)
                         .triggerAction(window))
                     .then(() => done(true), (error) => done(String(error)));",
                json!([self.extension]),
            )
            .await
            .context("Could not press the toolbar button of the extension")?;
        ensure!(
            pressed == Value::Bool(true),
            "The toolbar button of the extension failed: {pressed}"
        );
        Ok(())
    }

    pub async fn allow_permission_prompt(&self, timeout: Duration) -> Result<()> {
        if self.container.browser == Browser::Chrome {
            return self.allow_chrome_permission(timeout).await;
        }

        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            let pressed = self
                .chrome(
                    "const [done] = arguments;
                     const window = Services.wm.getMostRecentWindow('navigator:browser');
                     const notifications = window.PopupNotifications;
                     const prompt = notifications.getNotification('addon-webext-permissions');
                     const element = notifications.panel.querySelector('popupnotification');
                     if (!prompt || !element || notifications.panel.state !== 'open') return done(false);
                     element.button.click();
                     done(true);",
                    json!([]),
                )
                .await
                .context("Could not look for the permission prompt of the extension")?;
            if pressed == Value::Bool(true) {
                return Ok(());
            }

            if tokio::time::Instant::now() >= deadline {
                self.screenshot("timeout").await?;
                bail!("Firefox showed no permission prompt for the extension within {timeout:?}");
            }
            tokio::time::sleep(POLL).await;
        }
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

    pub async fn new_tab(&self) -> Result<String> {
        let window = self
            .command(
                reqwest::Method::POST,
                "/window/new",
                json!({ "type": "tab" }),
            )
            .await
            .context("Could not open a new tab")?;
        Ok(window["handle"]
            .as_str()
            .context("geckodriver returned no handle for the new tab")?
            .to_owned())
    }

    pub async fn switch_to(&self, handle: &str) -> Result<()> {
        self.command(
            reqwest::Method::POST,
            "/window",
            json!({ "handle": handle }),
        )
        .await
        .context("Could not switch tabs")?;
        if self.container.browser == Browser::Chrome {
            for (cmd, params) in [
                ("Page.bringToFront", json!({})),
                (
                    "Emulation.setFocusEmulationEnabled",
                    json!({ "enabled": true }),
                ),
            ] {
                self.command(
                    reqwest::Method::POST,
                    "/goog/cdp/execute",
                    json!({ "cmd": cmd, "params": params }),
                )
                .await
                .with_context(|| format!("Could not run {cmd}"))?;
            }
        }
        Ok(())
    }

    pub async fn find_tab(&self, marker: &str) -> Result<Option<String>> {
        for handle in self.tabs().await? {
            self.switch_to(&handle).await?;
            if self.url().await?.contains(marker) {
                return Ok(Some(handle));
            }
        }

        Ok(None)
    }

    pub async fn tabs(&self) -> Result<Vec<String>> {
        let handles = self.get("/window/handles").await?;
        handles
            .as_array()
            .context("geckodriver listed the tabs as something other than an array")?
            .iter()
            .map(|handle| {
                Ok(handle
                    .as_str()
                    .context("A tab handle is not a string")?
                    .to_owned())
            })
            .collect()
    }

    pub async fn url(&self) -> Result<String> {
        Ok(self
            .get("/url")
            .await?
            .as_str()
            .context("geckodriver returned a non-string address")?
            .to_owned())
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

    pub async fn enter_widget(&self, timeout: Duration) -> Result<()> {
        self.wait_until(
            "the site's swap tag",
            timeout,
            "return !!document.querySelector('eigenwallet-swap');",
            json!([]),
        )
        .await?;
        let tag = self.swap_tag().await?;

        let deadline = tokio::time::Instant::now() + timeout;
        let frame = loop {
            match self.widget_frame(&tag).await {
                Ok(frame) => break frame,
                Err(error) if tokio::time::Instant::now() >= deadline => {
                    return Err(
                        error.context("The extension did not put its widget in the swap tag")
                    );
                }
                Err(_) => tokio::time::sleep(POLL).await,
            }
        };
        self.command(reqwest::Method::POST, "/frame", json!({ "id": frame }))
            .await
            .context("Could not enter the widget frame")?;
        Ok(())
    }

    async fn swap_tag(&self) -> Result<String> {
        let tag = self
            .command(
                reqwest::Method::POST,
                "/element",
                json!({ "using": "css selector", "value": "eigenwallet-swap" }),
            )
            .await
            .context("Could not find the site's swap tag")?;
        Ok(tag[ELEMENT]
            .as_str()
            .context("geckodriver returned no element reference for the swap tag")?
            .to_owned())
    }

    pub async fn widget_address(&self) -> Result<String> {
        let tag = self.swap_tag().await?;
        let frame = self.widget_frame(&tag).await?;
        let frame = frame[ELEMENT]
            .as_str()
            .context("geckodriver returned no element reference for the widget frame")?;
        Ok(self
            .get(&format!("/element/{frame}/attribute/src"))
            .await
            .context("Could not read the address of the widget frame")?
            .as_str()
            .context("The widget frame has no address")?
            .to_owned())
    }

    pub async fn restart_extension(&self) -> Result<()> {
        if self.container.browser == Browser::Chrome {
            self.load_chrome_extension().await?;
            return Ok(());
        }

        self.command(
            reqwest::Method::POST,
            "/moz/addon/install",
            json!({ "path": "/extension", "temporary": true }),
        )
        .await
        .context("Could not install the extension again")?;
        Ok(())
    }

    async fn widget_frame(&self, tag: &str) -> Result<Value> {
        let host = self
            .shadow_element(tag, "div")
            .await
            .context("The swap tag has no widget host")?;
        let host = host[ELEMENT]
            .as_str()
            .context("geckodriver returned no element reference for the widget host")?;
        self.shadow_element(host, "iframe")
            .await
            .context("The widget host has no widget frame")
    }

    async fn shadow_element(&self, host: &str, selector: &str) -> Result<Value> {
        let root = self.get(&format!("/element/{host}/shadow")).await?;
        let root = root[SHADOW]
            .as_str()
            .context("geckodriver returned no shadow root reference")?;
        self.command(
            reqwest::Method::POST,
            &format!("/shadow/{root}/element"),
            json!({ "using": "css selector", "value": selector }),
        )
        .await
    }

    pub async fn enter_frame(&self, selector: &str) -> Result<()> {
        let frame = self
            .command(
                reqwest::Method::POST,
                "/element",
                json!({ "using": "css selector", "value": selector }),
            )
            .await
            .with_context(|| format!("Could not find the frame {selector}"))?;
        self.command(reqwest::Method::POST, "/frame", json!({ "id": frame }))
            .await
            .with_context(|| format!("Could not enter the frame {selector}"))?;
        Ok(())
    }

    pub async fn hold(
        &self,
        what: &str,
        duration: Duration,
        script: &str,
        args: Value,
    ) -> Result<()> {
        let start = tokio::time::Instant::now();
        loop {
            let value = self.script(script, args.clone()).await?;
            if matches!(value, Value::Null | Value::Bool(false)) {
                self.screenshot("hold-broken").await?;
                bail!(
                    "{what} stopped being true {:?} into a watch of {duration:?}",
                    start.elapsed()
                );
            }

            if start.elapsed() >= duration {
                return Ok(());
            }
            tokio::time::sleep(POLL).await;
        }
    }

    pub async fn click(&self, test_id: &str, timeout: Duration) -> Result<()> {
        self.wait_until(
            &format!("{test_id} to be clickable"),
            timeout,
            &format!(
                "const element = document.querySelector(`[data-testid=\"${{arguments[0]}}\"]`);
                 if (!element || !({ENABLED})) return false;
                 element.click();
                 return true;"
            ),
            json!([test_id]),
        )
        .await?;
        Ok(())
    }

    pub async fn press(&self, test_id: &str, timeout: Duration) -> Result<()> {
        self.wait_until(
            &format!("{test_id} to be pressable"),
            timeout,
            &format!(
                "const element = document.querySelector(`[data-testid=\"${{arguments[0]}}\"]`);
                 return !!element && {ENABLED};"
            ),
            json!([test_id]),
        )
        .await?;

        let element = self.element(test_id).await?;
        self.command(
            reqwest::Method::POST,
            &format!("/element/{element}/click"),
            json!({}),
        )
        .await
        .with_context(|| format!("Could not press {test_id}"))?;
        Ok(())
    }

    async fn element(&self, test_id: &str) -> Result<String> {
        let element = self
            .command(
                reqwest::Method::POST,
                "/element",
                json!({ "using": "css selector", "value": format!("[data-testid=\"{test_id}\"]") }),
            )
            .await
            .with_context(|| format!("Could not find {test_id}"))?;
        Ok(element[ELEMENT]
            .as_str()
            .with_context(|| format!("geckodriver returned no element reference for {test_id}"))?
            .to_owned())
    }

    pub async fn download(&self, test_id: &str, timeout: Duration) -> Result<PathBuf> {
        let downloads = self.output.join(DOWNLOADS);
        let before = files(&downloads)?;
        self.press(test_id, timeout).await?;

        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            let now = files(&downloads)?;
            let saving = now.iter().any(|file| {
                file.extension()
                    .is_some_and(|extension| extension == "part" || extension == "crdownload")
                    || hidden(file)
            });
            let mut new = Vec::new();
            for file in now
                .into_iter()
                .filter(|file| !before.contains(file) && !hidden(file))
            {
                match std::fs::metadata(&file) {
                    Ok(metadata) if metadata.len() > 0 => new.push(file),
                    Ok(_) => {}
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                    Err(error) => {
                        return Err(error)
                            .with_context(|| format!("Could not read {}", file.display()));
                    }
                }
            }
            let mut new = new.into_iter();
            if !saving && let Some(file) = new.next() {
                ensure!(
                    new.next().is_none(),
                    "{test_id} downloaded more than one file"
                );
                return Ok(file);
            }

            if tokio::time::Instant::now() >= deadline {
                self.screenshot("timeout").await?;
                bail!("Timed out after {timeout:?} waiting for the download of {test_id}");
            }
            tokio::time::sleep(POLL).await;
        }
    }

    pub async fn upload(&self, test_id: &str, file: &Path, timeout: Duration) -> Result<()> {
        let inside = file
            .strip_prefix(&self.output)
            .with_context(|| format!("{} is not in {}", file.display(), self.output.display()))?;
        let inside = Path::new("/output").join(inside);

        self.wait_until(
            &format!("{test_id} to be enabled"),
            timeout,
            "const element = document.querySelector(`[data-testid=\"${arguments[0]}\"]`);
             return !!element && !element.disabled;",
            json!([test_id]),
        )
        .await?;
        let element = self.element(test_id).await?;
        self.command(
            reqwest::Method::POST,
            &format!("/element/{element}/value"),
            json!({ "text": path(&inside)? }),
        )
        .await
        .with_context(|| format!("Could not choose {} in {test_id}", inside.display()))?;
        Ok(())
    }

    pub fn output(&self) -> &Path {
        &self.output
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

    pub fn stop(self) -> Result<()> {
        let name = self.container.name().to_owned();
        drop(self);

        let listed = std::process::Command::new("docker")
            .args(["ps", "--quiet", "--filter"])
            .arg(format!("name=^{name}$"))
            .output()
            .context("Could not run docker ps")?;
        ensure!(
            listed.status.success(),
            "docker ps failed: {}",
            String::from_utf8_lossy(&listed.stderr).trim()
        );
        ensure!(
            listed.stdout.trim_ascii().is_empty(),
            "The Firefox container {name} still runs after it was stopped"
        );
        Ok(())
    }
}

impl Drop for Firefox {
    fn drop(&mut self) {
        match std::fs::File::create(self.output.join(format!("{}.log", self.container.browser.name()))) {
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
            Err(error) => tracing::warn!(%error, "Could not create the browser log"),
        }

    }
}

fn files(directory: &Path) -> Result<Vec<PathBuf>> {
    std::fs::read_dir(directory)
        .with_context(|| format!("Could not list {}", directory.display()))?
        .map(|entry| {
            Ok(entry
                .with_context(|| format!("Could not list {}", directory.display()))?
                .path())
        })
        .collect()
}

fn hidden(file: &Path) -> bool {
    file.file_name()
        .is_some_and(|name| name.to_string_lossy().starts_with('.'))
}

fn path(path: &Path) -> Result<&str> {
    path.to_str()
        .with_context(|| format!("{} is not valid UTF-8", path.display()))
}
