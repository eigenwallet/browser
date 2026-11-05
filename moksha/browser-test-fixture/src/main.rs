use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

const CONTROL: &str = "127.0.0.1:57346";
const MAX_REQUEST: usize = 1024 * 1024;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum SpawnRequest {
    Canned {
        status: u16,
        content_type: String,
        body: String,
    },
    BlackHole,
}

#[derive(Serialize)]
struct SpawnResponse {
    id: u64,
    url: String,
}

#[derive(Clone)]
struct State {
    next_id: Arc<AtomicU64>,
    requests: Arc<Mutex<HashMap<u64, Arc<AtomicUsize>>>>,
}

fn main() -> Result<()> {
    let listener = TcpListener::bind(CONTROL).with_context(|| {
        format!("Could not bind the browser fixture control server to {CONTROL}")
    })?;
    let state = State {
        next_id: Arc::new(AtomicU64::new(1)),
        requests: Arc::new(Mutex::new(HashMap::new())),
    };

    println!("Moksha browser fixture listening on http://{CONTROL}");
    for stream in listener.incoming() {
        let stream = stream.context("The browser fixture control listener failed")?;
        let state = state.clone();
        std::thread::spawn(move || {
            if let Err(error) = serve_control(stream, &state) {
                eprintln!("Browser fixture control request failed: {error:#}");
            }
        });
    }
    Ok(())
}

fn serve_control(mut stream: TcpStream, state: &State) -> Result<()> {
    let request = read_request(&mut stream)?;
    if request.path.starts_with("/simple-cors-echo/") {
        let (status, body) = if request.method == "POST" {
            (200, serde_json::to_string(&request.body)?)
        } else {
            (405, "preflight not supported".to_owned())
        };
        let response = format!(
            "HTTP/1.1 {status} Fixture Response\r\n\
             Content-Type: application/json\r\n\
             Content-Length: {}\r\n\
             Access-Control-Allow-Origin: *\r\n\
             Connection: close\r\n\r\n{body}",
            body.len()
        );
        stream.write_all(response.as_bytes())?;
        return Ok(());
    }
    if request.method == "OPTIONS" {
        return write_response(&mut stream, 204, "text/plain", "");
    }
    if request.method == "GET" && request.path == "/health" {
        return write_response(&mut stream, 200, "text/plain", "ok");
    }
    if request.method == "GET" {
        if let Some(id) = request.path.strip_prefix("/requests/") {
            let id = id.parse::<u64>().context("Invalid browser fixture id")?;
            let requests = state
                .requests
                .lock()
                .map_err(|_| anyhow::anyhow!("The browser fixture registry is poisoned"))?;
            let count = requests
                .get(&id)
                .with_context(|| format!("Unknown browser fixture id {id}"))?
                .load(Ordering::Relaxed);
            return write_response(&mut stream, 200, "text/plain", &count.to_string());
        }
    }
    if request.method == "POST" && request.path == "/spawn" {
        let specification: SpawnRequest =
            serde_json::from_slice(&request.body).context("Invalid fixture specification")?;
        let response = spawn_backend(state, specification)?;
        return write_response(
            &mut stream,
            200,
            "application/json",
            &serde_json::to_string(&response).context("Could not encode the fixture response")?,
        );
    }

    write_response(&mut stream, 404, "text/plain", "not found")
}

fn spawn_backend(state: &State, specification: SpawnRequest) -> Result<SpawnResponse> {
    let listener = TcpListener::bind("127.0.0.1:0").context("Could not bind a fixture backend")?;
    let address = listener
        .local_addr()
        .context("Could not read the fixture backend address")?;
    let id = state.next_id.fetch_add(1, Ordering::Relaxed);
    let requests = Arc::new(AtomicUsize::new(0));
    state
        .requests
        .lock()
        .map_err(|_| anyhow::anyhow!("The browser fixture registry is poisoned"))?
        .insert(id, Arc::clone(&requests));

    std::thread::spawn(move || serve_backend(listener, specification, requests));
    Ok(SpawnResponse {
        id,
        url: format!("http://{address}"),
    })
}

fn serve_backend(listener: TcpListener, specification: SpawnRequest, requests: Arc<AtomicUsize>) {
    let specification = Arc::new(specification);
    for stream in listener.incoming() {
        let Ok(stream) = stream else {
            continue;
        };
        let specification = Arc::clone(&specification);
        let requests = Arc::clone(&requests);
        std::thread::spawn(move || serve_connection(stream, &specification, &requests));
    }
}

fn serve_connection(mut stream: TcpStream, specification: &SpawnRequest, requests: &AtomicUsize) {
    let Ok(request) = read_request(&mut stream) else {
        return;
    };
    if request.method == "OPTIONS" {
        let _ = write_response(&mut stream, 204, "text/plain", "");
        return;
    }

    requests.fetch_add(1, Ordering::Relaxed);
    match specification {
        SpawnRequest::Canned {
            status,
            content_type,
            body,
        } => {
            let _ = write_response(&mut stream, *status, content_type, body);
        }
        SpawnRequest::BlackHole => loop {
            std::thread::park();
        },
    }
}

struct Request {
    method: String,
    path: String,
    body: Vec<u8>,
}

fn read_request(stream: &mut TcpStream) -> Result<Request> {
    let mut bytes = Vec::new();
    let mut buffer = [0_u8; 4096];
    let header_end = loop {
        let read = stream
            .read(&mut buffer)
            .context("Could not read an HTTP request")?;
        if read == 0 {
            bail!("The HTTP request ended before its headers");
        }
        bytes.extend_from_slice(&buffer[..read]);
        anyhow::ensure!(bytes.len() <= MAX_REQUEST, "The HTTP request is too large");
        if let Some(end) = bytes.windows(4).position(|window| window == b"\r\n\r\n") {
            break end + 4;
        }
    };

    let headers =
        std::str::from_utf8(&bytes[..header_end]).context("HTTP headers are not UTF-8")?;
    let mut lines = headers.split("\r\n");
    let request_line = lines
        .next()
        .context("The HTTP request has no request line")?;
    let mut request_parts = request_line.split_whitespace();
    let method = request_parts
        .next()
        .context("The HTTP request has no method")?
        .to_owned();
    let path = request_parts
        .next()
        .context("The HTTP request has no path")?
        .to_owned();
    let content_length = lines
        .filter_map(|line| line.split_once(':'))
        .find(|(name, _)| name.eq_ignore_ascii_case("content-length"))
        .map(|(_, value)| value.trim().parse::<usize>());
    let content_length = if let Some(content_length) = content_length {
        content_length.context("Invalid HTTP Content-Length")?
    } else if method == "POST" {
        bail!("An HTTP POST request has no Content-Length");
    } else {
        0
    };
    anyhow::ensure!(content_length <= MAX_REQUEST, "The HTTP body is too large");

    while bytes.len() < header_end + content_length {
        let read = stream
            .read(&mut buffer)
            .context("Could not read the HTTP body")?;
        if read == 0 {
            bail!("The HTTP request ended inside its body");
        }
        bytes.extend_from_slice(&buffer[..read]);
    }

    Ok(Request {
        method,
        path,
        body: bytes[header_end..header_end + content_length].to_vec(),
    })
}

fn write_response(
    stream: &mut TcpStream,
    status: u16,
    content_type: &str,
    body: &str,
) -> Result<()> {
    let reason = match status {
        200 => "OK",
        204 => "No Content",
        400 => "Bad Request",
        404 => "Not Found",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        504 => "Gateway Timeout",
        _ => "Fixture Response",
    };
    let response = format!(
        "HTTP/1.1 {status} {reason}\r\n\
         Content-Type: {content_type}\r\n\
         Content-Length: {}\r\n\
         Access-Control-Allow-Origin: *\r\n\
         Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
         Access-Control-Allow-Headers: content-type\r\n\
         Connection: close\r\n\r\n{body}",
        body.len()
    );
    stream
        .write_all(response.as_bytes())
        .context("Could not write an HTTP fixture response")?;
    stream
        .flush()
        .context("Could not flush an HTTP fixture response")
}
