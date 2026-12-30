use anyhow::{Context, Result, bail, ensure};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;

#[derive(Debug, Clone)]
pub enum Fault {
    Hang,
    HeadersThenStall,
    TruncateBody { bytes: usize },
    Status { code: u16, include_cors: bool },
    CorruptBody,
    RejectPreflight,
    ForwardThenDrop,
    Json { body: String },
}

impl Fault {
    fn label(&self) -> &'static str {
        match self {
            Fault::Hang => "Hang",
            Fault::HeadersThenStall => "HeadersThenStall",
            Fault::TruncateBody { .. } => "TruncateBody",
            Fault::Status { .. } => "Status",
            Fault::CorruptBody => "CorruptBody",
            Fault::RejectPreflight => "RejectPreflight",
            Fault::ForwardThenDrop => "ForwardThenDrop",
            Fault::Json { .. } => "Json",
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct Matcher {
    pub method: Option<String>,
    pub path_contains: Option<String>,
}

impl Matcher {
    pub fn any() -> Self {
        Self::default()
    }

    pub fn method(method: impl Into<String>) -> Self {
        Self {
            method: Some(method.into()),
            ..Self::default()
        }
    }

    pub fn path(path_contains: impl Into<String>) -> Self {
        Self {
            path_contains: Some(path_contains.into()),
            ..Self::default()
        }
    }

    pub fn with_path(mut self, path_contains: impl Into<String>) -> Self {
        self.path_contains = Some(path_contains.into());
        self
    }

    fn matches(&self, req: &HttpRequest) -> bool {
        if let Some(expected) = &self.method
            && !req.method.eq_ignore_ascii_case(expected)
        {
            return false;
        }
        if let Some(needle) = &self.path_contains
            && !req.path.contains(needle.as_str())
        {
            return false;
        }
        true
    }
}

#[derive(Debug, Clone)]
pub struct Rule {
    pub matcher: Matcher,
    pub fault: Fault,
}

impl Rule {
    pub fn new(matcher: Matcher, fault: Fault) -> Self {
        Self { matcher, fault }
    }

    pub fn always(fault: Fault) -> Self {
        Self {
            matcher: Matcher::any(),
            fault,
        }
    }
}

#[derive(Debug, Clone)]
pub struct RequestRecord {
    pub method: String,
    pub path: String,
    pub forwarded: bool,
    pub upstream_status: Option<u16>,
    pub fault_applied: Option<String>,
}

struct ProxyState {
    rules: Vec<Rule>,
    journal: Vec<RequestRecord>,
}

pub struct HttpProxy {
    url: String,
    state: Arc<Mutex<ProxyState>>,
    shutdown: watch::Sender<bool>,
    accept_task: tokio::task::JoinHandle<()>,
}

impl HttpProxy {
    pub async fn start(upstream: impl Into<String>) -> Result<Self> {
        let upstream = upstream.into().trim_end_matches('/').to_owned();
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .context("Failed to bind HttpProxy listener")?;
        let port = listener
            .local_addr()
            .context("HttpProxy listener has no local address")?
            .port();
        let url = format!("http://127.0.0.1:{port}");

        let state = Arc::new(Mutex::new(ProxyState {
            rules: Vec::new(),
            journal: Vec::new(),
        }));
        let client = reqwest::Client::new();
        let (shutdown, shutdown_rx) = watch::channel(false);

        let accept_state = Arc::clone(&state);
        let accept_task = tokio::spawn(async move {
            loop {
                let mut rx = shutdown_rx.clone();
                let accepted = tokio::select! {
                    res = listener.accept() => res,
                    _ = rx.changed() => break,
                };
                let Ok((stream, _)) = accepted else {
                    break;
                };
                let upstream = upstream.clone();
                let client = client.clone();
                let state = Arc::clone(&accept_state);
                let conn_shutdown = shutdown_rx.clone();
                tokio::spawn(async move {
                    if let Err(err) =
                        handle_connection(stream, &upstream, &client, &state, conn_shutdown).await
                    {
                        tracing::debug!(?err, "HttpProxy connection ended with error");
                    }
                });
            }
        });

        Ok(Self {
            url,
            state,
            shutdown,
            accept_task,
        })
    }

    pub async fn start_with_fault(upstream: impl Into<String>, fault: Fault) -> Result<Self> {
        let proxy = Self::start(upstream).await?;
        proxy.set_rules(vec![Rule::always(fault)]);
        Ok(proxy)
    }

    pub fn dead_url() -> Result<String> {
        Ok(format!("http://127.0.0.1:{}", crate::free_port()?))
    }

    pub fn url(&self) -> &str {
        &self.url
    }

    pub fn set_rules(&self, rules: Vec<Rule>) {
        let mut guard = self.state.lock().expect("proxy state lock poisoned");
        guard.rules = rules;
    }

    pub fn journal(&self) -> Vec<RequestRecord> {
        let guard = self.state.lock().expect("proxy state lock poisoned");
        guard.journal.clone()
    }

    pub fn app_request_count(&self) -> usize {
        let guard = self.state.lock().expect("proxy state lock poisoned");
        guard
            .journal
            .iter()
            .filter(|rec| !rec.method.eq_ignore_ascii_case("OPTIONS"))
            .count()
    }
}

impl Drop for HttpProxy {
    fn drop(&mut self) {
        let _ = self.shutdown.send(true);
        self.accept_task.abort();
    }
}

struct HttpRequest {
    method: String,
    path: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

async fn handle_connection(
    mut stream: TcpStream,
    upstream: &str,
    client: &reqwest::Client,
    state: &Arc<Mutex<ProxyState>>,
    shutdown: watch::Receiver<bool>,
) -> Result<()> {
    let Some(req) = read_http_request(&mut stream).await? else {
        return Ok(());
    };

    if req.method.eq_ignore_ascii_case("OPTIONS") {
        let reject = {
            let guard = state.lock().expect("proxy state lock poisoned");
            guard
                .rules
                .iter()
                .any(|rule| matches!(rule.fault, Fault::RejectPreflight) && rule.matcher.matches(&req))
        };
        if reject {
            record(state, &req, false, None, Some("RejectPreflight"));
            let response = "HTTP/1.1 405 Method Not Allowed\r\n\
                 Content-Type: text/plain\r\n\
                 Content-Length: 18\r\n\
                 Connection: close\r\n\
                 \r\n\
                 Method Not Allowed";
            stream.write_all(response.as_bytes()).await?;
            stream.flush().await?;
            return Ok(());
        }

        record(state, &req, false, None, None);
        let response = "HTTP/1.1 204 No Content\r\n\
             Access-Control-Allow-Origin: *\r\n\
             Access-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS\r\n\
             Access-Control-Allow-Headers: *\r\n\
             Access-Control-Max-Age: 0\r\n\
             Content-Length: 0\r\n\
             Connection: close\r\n\
             \r\n";
        stream.write_all(response.as_bytes()).await?;
        stream.flush().await?;
        return Ok(());
    }

    let matched_fault = {
        let guard = state.lock().expect("proxy state lock poisoned");
        guard
            .rules
            .iter()
            .find(|rule| !matches!(rule.fault, Fault::RejectPreflight) && rule.matcher.matches(&req))
            .map(|rule| rule.fault.clone())
    };
    let Some(fault) = matched_fault else {
        let upstream_resp = forward_to_upstream(client, upstream, &req).await?;
        record(state, &req, true, Some(upstream_resp.status), None);
        write_upstream_response(&mut stream, &upstream_resp, None).await?;
        return Ok(());
    };

    let fault_label = fault.label();
    match fault {
        Fault::Hang => {
            record(state, &req, false, None, Some(fault_label));
            hold_until_closed(&mut stream, shutdown).await;
        }
        Fault::HeadersThenStall => {
            record(state, &req, false, None, Some(fault_label));
            let headers = "HTTP/1.1 200 OK\r\n\
                 Content-Type: text/plain\r\n\
                 Content-Length: 4096\r\n\
                 Access-Control-Allow-Origin: *\r\n\
                 Connection: close\r\n\
                 \r\n";
            stream.write_all(headers.as_bytes()).await?;
            stream.flush().await?;
            hold_until_closed(&mut stream, shutdown).await;
        }
        Fault::TruncateBody { bytes } => {
            let upstream_resp = forward_to_upstream(client, upstream, &req).await?;
            record(
                state,
                &req,
                true,
                Some(upstream_resp.status),
                Some(fault_label),
            );
            write_upstream_response(&mut stream, &upstream_resp, Some(bytes)).await?;
        }
        Fault::Status { code, include_cors } => {
            record(state, &req, false, None, Some(fault_label));
            let reason = reqwest::StatusCode::from_u16(code)
                .ok()
                .and_then(|s| s.canonical_reason())
                .unwrap_or("");
            let cors = if include_cors {
                "Access-Control-Allow-Origin: *\r\n"
            } else {
                ""
            };
            let header = format!(
                "HTTP/1.1 {code} {reason}\r\n\
                 Content-Type: text/plain\r\n\
                 {cors}\
                 Content-Length: {}\r\n\
                 Connection: close\r\n\
                 \r\n",
                reason.len()
            );
            stream.write_all(header.as_bytes()).await?;
            stream.write_all(reason.as_bytes()).await?;
            stream.flush().await?;
        }
        Fault::CorruptBody => {
            let upstream_resp = forward_to_upstream(client, upstream, &req).await?;
            record(
                state,
                &req,
                true,
                Some(upstream_resp.status),
                Some(fault_label),
            );
            let body = "<html>not an api</html>";
            let response = format!(
                "HTTP/1.1 200 OK\r\n\
                 Content-Type: text/html\r\n\
                 Access-Control-Allow-Origin: *\r\n\
                 Content-Length: {}\r\n\
                 Connection: close\r\n\
                 \r\n\
                 {body}",
                body.len()
            );
            stream.write_all(response.as_bytes()).await?;
            stream.flush().await?;
        }
        Fault::ForwardThenDrop => {
            let upstream_resp = forward_to_upstream(client, upstream, &req).await?;
            if !(200..300).contains(&upstream_resp.status) {
                tracing::warn!(
                    status = upstream_resp.status,
                    path = %req.path,
                    "ForwardThenDrop upstream returned non-2xx"
                );
            }
            record(
                state,
                &req,
                true,
                Some(upstream_resp.status),
                Some(fault_label),
            );
            stream.write_all(b"HTTP/1.1 ").await?;
        }
        Fault::Json { body } => {
            record(state, &req, false, None, Some(fault_label));
            let response = format!(
                "HTTP/1.1 200 OK\r\n\
                 Content-Type: application/json\r\n\
                 Access-Control-Allow-Origin: *\r\n\
                 Content-Length: {}\r\n\
                 Connection: close\r\n\
                 \r\n\
                 {body}",
                body.len()
            );
            stream.write_all(response.as_bytes()).await?;
            stream.flush().await?;
        }
        Fault::RejectPreflight => unreachable!("RejectPreflight only matches OPTIONS"),
    }

    Ok(())
}

fn record(
    state: &Arc<Mutex<ProxyState>>,
    req: &HttpRequest,
    forwarded: bool,
    upstream_status: Option<u16>,
    fault_applied: Option<&str>,
) {
    let mut guard = state.lock().expect("proxy state lock poisoned");
    guard.journal.push(RequestRecord {
        method: req.method.clone(),
        path: req.path.clone(),
        forwarded,
        upstream_status,
        fault_applied: fault_applied.map(str::to_owned),
    });
}

struct UpstreamResponse {
    status: u16,
    reason: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

async fn forward_to_upstream(
    client: &reqwest::Client,
    upstream: &str,
    req: &HttpRequest,
) -> Result<UpstreamResponse> {
    let method = reqwest::Method::from_bytes(req.method.as_bytes())
        .with_context(|| format!("Invalid HTTP method: {}", req.method))?;
    let target = format!("{upstream}{}", req.path);
    let mut builder = client.request(method, &target);

    for (name, value) in &req.headers {
        if is_hop_by_hop(name) || name.eq_ignore_ascii_case("accept-encoding") {
            continue;
        }
        builder = builder.header(name.as_str(), value.as_str());
    }

    if !req.body.is_empty() {
        builder = builder.body(req.body.clone());
    }

    let response = builder
        .send()
        .await
        .with_context(|| format!("Failed to forward {} {target} to upstream", req.method))?;

    let status_code = response.status();
    let status = status_code.as_u16();
    let reason = status_code.canonical_reason().unwrap_or("").to_owned();

    let mut headers = Vec::new();
    for (name, value) in response.headers() {
        let name_str = name.as_str();
        if is_hop_by_hop(name_str) || name_str.eq_ignore_ascii_case("content-encoding") {
            continue;
        }
        if let Ok(val_str) = value.to_str() {
            headers.push((name_str.to_owned(), val_str.to_owned()));
        }
    }

    let body = response
        .bytes()
        .await
        .with_context(|| format!("Failed to read upstream body for {target}"))?
        .to_vec();

    Ok(UpstreamResponse {
        status,
        reason,
        headers,
        body,
    })
}

async fn write_upstream_response(
    stream: &mut TcpStream,
    resp: &UpstreamResponse,
    truncate_to: Option<usize>,
) -> Result<()> {
    let body_slice = if let Some(limit) = truncate_to {
        ensure!(
            limit < resp.body.len(),
            "TruncateBody limit {limit} >= body length {}",
            resp.body.len()
        );
        &resp.body[..limit]
    } else {
        &resp.body
    };

    let mut head = format!("HTTP/1.1 {} {}\r\n", resp.status, resp.reason);
    let mut has_cors = false;
    for (name, value) in &resp.headers {
        if name.eq_ignore_ascii_case("cache-control") {
            continue;
        }
        if name.eq_ignore_ascii_case("access-control-allow-origin") {
            has_cors = true;
        }
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    head.push_str("Cache-Control: no-store\r\n");
    if !has_cors {
        head.push_str("Access-Control-Allow-Origin: *\r\n");
    }
    head.push_str(&format!("Content-Length: {}\r\n", resp.body.len()));
    head.push_str("Connection: close\r\n\r\n");

    stream.write_all(head.as_bytes()).await?;
    stream.write_all(body_slice).await?;
    stream.flush().await?;
    Ok(())
}

async fn hold_until_closed(stream: &mut TcpStream, mut shutdown: watch::Receiver<bool>) {
    let mut buf = [0u8; 64];
    loop {
        tokio::select! {
            res = stream.read(&mut buf) => {
                match res {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {}
                }
            }
            _ = shutdown.changed() => break,
        }
    }
}

async fn read_http_request(stream: &mut TcpStream) -> Result<Option<HttpRequest>> {
    let mut buf = Vec::with_capacity(4096);
    let mut tmp = [0u8; 4096];

    let header_end = loop {
        if let Some(pos) = find_header_end(&buf) {
            break pos;
        }
        let n = stream.read(&mut tmp).await?;
        if n == 0 {
            if buf.is_empty() {
                return Ok(None);
            }
            bail!("Client closed connection before sending complete HTTP headers");
        }
        buf.extend_from_slice(&tmp[..n]);
        if buf.len() > 1024 * 1024 {
            bail!("HTTP request headers exceeded 1 MiB limit");
        }
    };

    let header_text =
        std::str::from_utf8(&buf[..header_end]).context("HTTP request headers were not UTF-8")?;
    let mut lines = header_text.split("\r\n");
    let request_line = lines.next().context("Empty HTTP request")?;
    let mut parts = request_line.split_whitespace();
    let method = parts
        .next()
        .context("Missing HTTP method")?
        .to_owned();
    let path = parts
        .next()
        .context("Missing HTTP request target")?
        .to_owned();

    let mut headers = Vec::new();
    let mut content_length: Option<usize> = None;
    let mut chunked = false;

    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        let name = name.trim().to_owned();
        let value = value.trim().to_owned();
        if name.eq_ignore_ascii_case("content-length") {
            content_length = Some(
                value
                    .parse::<usize>()
                    .with_context(|| format!("Invalid Content-Length: {value}"))?,
            );
        }
        if name.eq_ignore_ascii_case("transfer-encoding")
            && value.to_ascii_lowercase().contains("chunked")
        {
            chunked = true;
        }
        headers.push((name, value));
    }

    if chunked {
        bail!("Chunked request bodies are not supported by HttpProxy");
    }

    let mut body_buf = buf.split_off(header_end + 4);
    let body = if let Some(len) = content_length {
        while body_buf.len() < len {
            let n = stream.read(&mut tmp).await?;
            if n == 0 {
                bail!(
                    "Client closed connection after {} of {len} body bytes",
                    body_buf.len()
                );
            }
            body_buf.extend_from_slice(&tmp[..n]);
        }
        body_buf.truncate(len);
        body_buf
    } else {
        Vec::new()
    };

    Ok(Some(HttpRequest {
        method,
        path,
        headers,
        body,
    }))
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn is_hop_by_hop(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "host"
            | "connection"
            | "keep-alive"
            | "proxy-connection"
            | "te"
            | "trailer"
            | "transfer-encoding"
            | "upgrade"
            | "content-length"
    )
}
