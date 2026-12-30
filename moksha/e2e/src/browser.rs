use anyhow::{Context, Result, bail};
use axum::Router;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path as AxumPath, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use futures::{SinkExt, StreamExt};
use moksha_e2e_wire::{Command, CommandResult, Envelope, Reply};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use swap_test_harness::browser::{Browser, BrowserContainer};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, oneshot};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
const CALL_TIMEOUT: Duration = Duration::from_secs(60);

struct AbortOnDrop(tokio::task::JoinHandle<()>);

impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

pub struct BrowserPeer {
    webdriver_url: String,
    session_id: String,
    client: reqwest::Client,
    next_id: AtomicU64,
    tx: mpsc::UnboundedSender<PendingCall>,
    _ws_task: AbortOnDrop,
    _server_task: AbortOnDrop,
    _container: BrowserContainer,
}

struct PendingCall {
    envelope: Envelope,
    reply_tx: oneshot::Sender<CommandResult>,
}

#[derive(Clone)]
struct ServerState {
    host_dir: PathBuf,
    pkg_dir: PathBuf,
    ws_tx: Arc<Mutex<Option<oneshot::Sender<WebSocket>>>>,
}

impl BrowserPeer {
    pub async fn start() -> Result<Self> {
        let wasm_root = crate::repository_root().join("moksha/e2e/wasm");
        let host_dir = wasm_root.join("host");
        let pkg_dir = wasm_root.join("pkg");

        for built in [
            "moksha_e2e_wasm.js",
            "extension-storage.js",
            "extension-worker.js",
        ] {
            if !pkg_dir.join(built).exists() {
                bail!(
                    "No {built} in {}. Run `just moksha test backends` or build moksha/e2e/wasm first",
                    pkg_dir.display()
                );
            }
        }

        let (ws_tx, ws_rx) = oneshot::channel::<WebSocket>();
        let state = ServerState {
            host_dir,
            pkg_dir,
            ws_tx: Arc::new(Mutex::new(Some(ws_tx))),
        };

        let app = Router::new()
            .route("/", get(serve_index))
            .route("/worker.js", get(serve_worker))
            .route("/storage.js", get(serve_storage))
            .route("/extension-worker.js", get(serve_extension_worker))
            .route("/pkg/{*path}", get(serve_pkg))
            .route("/ws", get(ws_upgrade))
            .with_state(state);

        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .context("Failed to bind E2E browser host server")?;
        let port = listener
            .local_addr()
            .context("E2E browser host listener has no local address")?
            .port();

        let server_task = AbortOnDrop(tokio::spawn(async move {
            if let Err(err) = axum::serve(listener, app).await {
                tracing::debug!(?err, "E2E browser host server exited");
            }
        }));

        let container = Browser::from_env()?
            .start("e2e", &[])
            .await
            .context("Could not start browser container for E2E peer")?;
        let webdriver_url = container.webdriver_url().to_owned();
        let client = reqwest::Client::new();

        let session_id = open_webdriver_session(&client, &container).await?;
        let page_url = format!("http://127.0.0.1:{port}/?ws=ws://127.0.0.1:{port}/ws");

        webdriver_request(
            &client,
            &webdriver_url,
            &format!("/session/{session_id}/url"),
            &json!({ "url": page_url }),
        )
        .await
        .with_context(|| format!("Failed to navigate the browser to {page_url}"))?;

        let socket = tokio::time::timeout(CONNECT_TIMEOUT, ws_rx)
            .await
            .with_context(|| {
                format!(
                    "Timed out after {CONNECT_TIMEOUT:?} waiting for the worker to connect on /ws"
                )
            })?
            .context("WebSocket handshake channel closed before worker connected")?;

        let (tx, rx) = mpsc::unbounded_channel();
        let ws_task = AbortOnDrop(tokio::spawn(run_ws_loop(socket, rx)));

        Ok(Self {
            webdriver_url,
            session_id,
            client,
            next_id: AtomicU64::new(1),
            tx,
            _ws_task: ws_task,
            _server_task: server_task,
            _container: container,
        })
    }

    pub async fn call(&self, command: Command) -> Result<CommandResult> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (reply_tx, reply_rx) = oneshot::channel();
        self.tx
            .send(PendingCall {
                envelope: Envelope { id, command },
                reply_tx,
            })
            .map_err(|_| anyhow::anyhow!("BrowserPeer WebSocket loop has stopped"))?;

        tokio::time::timeout(CALL_TIMEOUT, reply_rx)
            .await
            .with_context(|| format!("Timed out after {CALL_TIMEOUT:?} waiting for reply #{id}"))?
            .with_context(|| format!("WebSocket closed before reply #{id} arrived"))
    }

    pub async fn execute_async(&self, script: &str, args: Vec<Value>) -> Result<Value> {
        webdriver_request(
            &self.client,
            &self.webdriver_url,
            &format!("/session/{}/execute/async", self.session_id),
            &json!({ "script": script, "args": args }),
        )
        .await
        .context("Failed to run a script on the host page")
    }
}

impl Drop for BrowserPeer {
    fn drop(&mut self) {
        close_webdriver_session_sync(&self.webdriver_url, &self.session_id);
    }
}

async fn run_ws_loop(socket: WebSocket, mut rx: mpsc::UnboundedReceiver<PendingCall>) {
    let (mut sink, mut stream) = socket.split();
    let mut inflight: HashMap<u64, oneshot::Sender<CommandResult>> = HashMap::new();

    loop {
        tokio::select! {
            outbound = rx.recv() => {
                let Some(call) = outbound else {
                    break;
                };
                let id = call.envelope.id;
                let Ok(payload) = serde_json::to_string(&call.envelope) else {
                    tracing::error!(id, "Failed to serialize E2E command envelope");
                    continue;
                };
                inflight.insert(id, call.reply_tx);
                if let Err(err) = sink.send(Message::Text(payload.into())).await {
                    tracing::warn!(?err, id, "Failed to send command over WebSocket");
                    inflight.remove(&id);
                    break;
                }
            }
            inbound = stream.next() => {
                let Some(frame) = inbound else {
                    break;
                };
                let Ok(message) = frame else {
                    break;
                };
                match message {
                    Message::Text(text) => {
                        let Ok(reply) = serde_json::from_str::<Reply>(text.as_str()) else {
                            tracing::warn!(%text, "Ignoring malformed reply from browser worker");
                            continue;
                        };
                        if let Some(reply_tx) = inflight.remove(&reply.id) {
                            let _ = reply_tx.send(reply.result);
                        }
                    }
                    Message::Ping(data) => {
                        let _ = sink.send(Message::Pong(data)).await;
                    }
                    Message::Close(_) => break,
                    Message::Binary(_) | Message::Pong(_) => {}
                }
            }
        }
    }
}

async fn open_webdriver_session(
    client: &reqwest::Client,
    container: &BrowserContainer,
) -> Result<String> {
    let capabilities = match container.browser {
        Browser::Firefox => json!({
            "browserName": "firefox",
            "moz:firefoxOptions": { "prefs": {
                "devtools.console.stdout.content": true,
                "devtools.console.stdout.chrome": true,
            }},
        }),
        Browser::Chrome => json!({
            "browserName": "chrome",
            "goog:chromeOptions": {
                "binary": "/opt/chrome/chrome",
                "args": ["--no-sandbox"],
            },
        }),
    };
    let value = webdriver_request(
        client,
        container.webdriver_url(),
        "/session",
        &json!({ "capabilities": { "alwaysMatch": capabilities } }),
    )
    .await
    .context("Could not open WebDriver session")?;

    Ok(value["sessionId"]
        .as_str()
        .context("WebDriver answered without a sessionId")?
        .to_owned())
}

async fn webdriver_request(
    client: &reqwest::Client,
    webdriver_url: &str,
    path: &str,
    body: &Value,
) -> Result<Value> {
    let response = client
        .post(format!("{webdriver_url}{path}"))
        .json(body)
        .send()
        .await
        .with_context(|| format!("Could not reach WebDriver for {path}"))?;
    let status = response.status();
    let mut body: Value = response
        .json()
        .await
        .with_context(|| format!("WebDriver answered {path} with non-JSON ({status})"))?;

    if !status.is_success() {
        bail!(
            "WebDriver refused {path} ({status}): {} {}",
            body["value"]["error"],
            body["value"]["message"]
        );
    }

    Ok(body["value"].take())
}

fn close_webdriver_session_sync(webdriver_url: &str, session_id: &str) {
    let Some(host_port) = webdriver_url
        .strip_prefix("http://")
        .map(|s| s.trim_end_matches('/'))
    else {
        return;
    };
    let Ok(mut stream) = std::net::TcpStream::connect(host_port) else {
        return;
    };
    let timeout = Some(Duration::from_secs(2));
    let _ = stream.set_write_timeout(timeout);
    let _ = stream.set_read_timeout(timeout);
    let request = format!(
        "DELETE /session/{session_id} HTTP/1.1\r\nHost: {host_port}\r\nConnection: close\r\n\r\n"
    );
    let _ = stream.write_all(request.as_bytes());
    let mut sink = [0u8; 256];
    let _ = stream.read(&mut sink);
}

async fn ws_upgrade(ws: WebSocketUpgrade, State(state): State<ServerState>) -> Response {
    ws.on_upgrade(move |socket| async move {
        let sender = state.ws_tx.lock().expect("ws_tx lock poisoned").take();
        if let Some(tx) = sender {
            let _ = tx.send(socket);
        }
    })
}

async fn serve_index(State(state): State<ServerState>) -> Response {
    serve_file(&state.host_dir.join("index.html")).await
}

async fn serve_worker(State(state): State<ServerState>) -> Response {
    serve_file(&state.host_dir.join("worker.js")).await
}

async fn serve_storage(State(state): State<ServerState>) -> Response {
    serve_file(&state.host_dir.join("storage.js")).await
}

async fn serve_extension_worker(State(state): State<ServerState>) -> Response {
    serve_file(&state.pkg_dir.join("extension-worker.js")).await
}

async fn serve_pkg(State(state): State<ServerState>, AxumPath(rel): AxumPath<String>) -> Response {
    let rel_path = Path::new(&rel);
    if rel_path
        .components()
        .any(|c| !matches!(c, Component::Normal(_)))
    {
        return StatusCode::BAD_REQUEST.into_response();
    }
    serve_file(&state.pkg_dir.join(rel_path)).await
}

async fn serve_file(path: &Path) -> Response {
    let Ok(bytes) = tokio::fs::read(path).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, content_type_for(path)),
            (header::CACHE_CONTROL, "no-store"),
        ],
        bytes,
    )
        .into_response()
}

fn content_type_for(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()) {
        Some("html") => "text/html; charset=utf-8",
        Some("js") => "application/javascript; charset=utf-8",
        Some("wasm") => "application/wasm",
        _ => "application/octet-stream",
    }
}
