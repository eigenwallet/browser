use std::{collections::HashSet, time::Duration};

use anyhow::{Context, Result, ensure};
use libp2p_identity::PeerId;
use reqwest::{Client, Url};
use tokio::sync::{mpsc, oneshot};

const REFRESH_INTERVAL: Duration = Duration::from_secs(60);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_LIST_BYTES: usize = 1024 * 1024;

#[derive(Clone)]
pub enum Whitelist {
    Enforced(WhitelistHandle),
    Bypassed,
}

#[derive(Clone)]
pub struct WhitelistHandle {
    queries: mpsc::Sender<Contains>,
}

struct Contains {
    peer: PeerId,
    reply: oneshot::Sender<Result<bool>>,
}

struct WhitelistActor {
    peers: Option<HashSet<PeerId>>,
    queries: mpsc::Receiver<Contains>,
}

impl Whitelist {
    pub async fn spawn(url: &str) -> Result<Self> {
        Self::spawn_with_interval(url, REFRESH_INTERVAL)
    }

    fn spawn_with_interval(url: &str, interval: Duration) -> Result<Self> {
        let url = Url::parse(url).context("Invalid whitelist URL")?;
        ensure!(
            matches!(url.scheme(), "https" | "http") && url.host_str().is_some(),
            "The whitelist URL must use HTTP or HTTPS"
        );
        ensure!(
            url.username().is_empty() && url.password().is_none(),
            "The whitelist URL must not carry credentials"
        );
        let client = Client::builder()
            .timeout(REQUEST_TIMEOUT)
            .build()
            .context("Could not build the whitelist HTTP client")?;
        let (handle, actor) = WhitelistActor::new(None);
        tokio::spawn(actor.run(client, url, interval));
        Ok(handle)
    }

    pub async fn contains(&self, peer: &PeerId) -> Result<bool> {
        let Self::Enforced(handle) = self else {
            return Ok(true);
        };
        let (reply, response) = oneshot::channel();
        handle
            .queries
            .send(Contains { peer: *peer, reply })
            .await
            .context("The whitelist actor stopped")?;
        response
            .await
            .context("The whitelist actor did not answer")?
    }

    #[cfg(test)]
    pub(crate) fn from_peers(peers: HashSet<PeerId>) -> Self {
        let (handle, mut actor) = WhitelistActor::new(Some(peers));
        tokio::spawn(async move {
            while let Some(query) = actor.queries.recv().await {
                actor.answer(query);
            }
        });
        handle
    }
}

impl WhitelistActor {
    fn new(peers: Option<HashSet<PeerId>>) -> (Whitelist, Self) {
        let (queries, receiver) = mpsc::channel(64);
        (
            Whitelist::Enforced(WhitelistHandle { queries }),
            Self {
                peers,
                queries: receiver,
            },
        )
    }

    async fn run(mut self, client: Client, url: Url, interval: Duration) {
        let mut refresh = Box::pin(fetch_after(Duration::ZERO, &client, &url));
        loop {
            tokio::select! {
                query = self.queries.recv() => {
                    let Some(query) = query else { return; };
                    self.answer(query);
                }
                result = &mut refresh => {
                    self.finish_refresh(result);
                    refresh = Box::pin(fetch_after(interval, &client, &url));
                }
            }
        }
    }

    fn answer(&self, query: Contains) {
        let result = self
            .peers
            .as_ref()
            .context("The whitelist is unavailable")
            .map(|peers| peers.contains(&query.peer));
        let _ = query.reply.send(result);
    }

    fn finish_refresh(&mut self, result: Result<HashSet<PeerId>>) {
        match result {
            Ok(peers) => {
                tracing::info!(count = peers.len(), "Loaded whitelisted sync peers");
                self.peers = Some(peers);
            }
            Err(error) => tracing::warn!(
                error = format_args!("{error:#}"),
                has_cached_list = self.peers.is_some(),
                "Whitelist fetch failed; keeping the last successful list"
            ),
        }
    }
}

async fn fetch_after(delay: Duration, client: &Client, url: &Url) -> Result<HashSet<PeerId>> {
    tokio::time::sleep(delay).await;
    fetch(client, url).await
}

async fn fetch(client: &Client, url: &Url) -> Result<HashSet<PeerId>> {
    let mut response = client
        .get(url.clone())
        .send()
        .await
        .context("Could not fetch the whitelist")?
        .error_for_status()
        .context("The whitelist returned an error status")?;
    ensure!(
        response.status().is_success(),
        "The whitelist returned {}",
        response.status()
    );
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .context("Could not read the whitelist")?
    {
        ensure!(
            body.len() + chunk.len() <= MAX_LIST_BYTES,
            "The whitelist exceeds 1 MiB"
        );
        body.extend_from_slice(&chunk);
    }
    let text = std::str::from_utf8(&body).context("The whitelist is not UTF-8")?;
    parse(text)
}

fn parse(text: &str) -> Result<HashSet<PeerId>> {
    text.lines()
        .enumerate()
        .filter(|(_, line)| !line.trim().is_empty())
        .map(|(index, line)| {
            line.trim()
                .parse()
                .with_context(|| format!("Invalid peer ID on line {}", index + 1))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        Router,
        body::Body,
        extract::State,
        http::{Request, StatusCode},
        routing::get,
    };
    use libp2p_identity::Keypair;
    use std::sync::Arc;
    use tokio::sync::{Notify, RwLock};
    use tower::ServiceExt as _;

    #[test]
    fn parses_lines_and_rejects_an_invalid_list_in_full() {
        let peer = Keypair::generate_ed25519().public().to_peer_id();
        assert_eq!(
            parse(&format!("\n {peer}\r\n{peer}\n")).unwrap(),
            [peer].into()
        );
        assert!(parse("").unwrap().is_empty());
        assert!(
            parse(&format!("{peer}\ninvalid"))
                .unwrap_err()
                .to_string()
                .contains("line 2")
        );
    }

    type Reply = Arc<RwLock<(StatusCode, Vec<u8>)>>;

    async fn source(body: Vec<u8>) -> (Url, Reply, Arc<Notify>) {
        let reply = Arc::new(RwLock::new((StatusCode::OK, body)));
        let started = Arc::new(Notify::new());
        let router = Router::new()
            .route(
                "/peers",
                get(
                    |State((reply, started)): State<(Reply, Arc<Notify>)>| async move {
                        started.notify_one();
                        reply.read().await.clone()
                    },
                ),
            )
            .with_state((reply.clone(), started.clone()));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/peers", listener.local_addr().unwrap())
            .parse()
            .unwrap();
        tokio::spawn(async move {
            axum::serve(listener, router).await.unwrap();
        });
        (url, reply, started)
    }

    #[tokio::test]
    async fn fetch_rejects_http_errors_invalid_utf8_and_oversized_lists() {
        let (url, reply, _) = source(vec![]).await;
        let client = Client::new();
        for response in [
            (StatusCode::BAD_GATEWAY, vec![]),
            (StatusCode::NOT_MODIFIED, vec![]),
            (StatusCode::OK, vec![0xff]),
            (StatusCode::OK, vec![b'\n'; MAX_LIST_BYTES + 1]),
            (StatusCode::OK, b"not a peer ID".to_vec()),
        ] {
            *reply.write().await = response;
            assert!(fetch(&client, &url).await.is_err());
        }
    }

    #[test]
    fn failed_refreshes_keep_the_last_successful_list() {
        let peer = Keypair::generate_ed25519().public().to_peer_id();
        let (_handle, mut actor) = WhitelistActor::new(None);
        actor.finish_refresh(Err(anyhow::anyhow!("offline")));
        assert!(actor.peers.is_none());
        actor.finish_refresh(Ok([peer].into()));
        for _ in 0..3 {
            actor.finish_refresh(Err(anyhow::anyhow!("offline")));
            assert!(actor.peers.as_ref().unwrap().contains(&peer));
        }
        actor.finish_refresh(Ok(HashSet::new()));
        assert!(actor.peers.as_ref().unwrap().is_empty());
    }

    async fn wait_for_membership(whitelist: &Whitelist, peer: &PeerId, expected: bool) {
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if whitelist
                    .contains(peer)
                    .await
                    .is_ok_and(|allowed| allowed == expected)
                {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn actor_retries_initial_failure_and_applies_later_valid_lists() {
        let peer = Keypair::generate_ed25519().public().to_peer_id();
        let (url, reply, _) = source(vec![]).await;
        *reply.write().await = (StatusCode::BAD_GATEWAY, vec![]);
        let whitelist =
            Whitelist::spawn_with_interval(url.as_str(), Duration::from_millis(10)).unwrap();
        assert!(whitelist.contains(&peer).await.is_err());
        *reply.write().await = (StatusCode::OK, peer.to_string().into_bytes());
        wait_for_membership(&whitelist, &peer, true).await;
        *reply.write().await = (StatusCode::OK, vec![]);
        wait_for_membership(&whitelist, &peer, false).await;
    }

    #[tokio::test]
    async fn actor_answers_queries_while_the_fetch_is_pending_and_stops_when_dropped() {
        let peer = Keypair::generate_ed25519().public().to_peer_id();
        let (url, reply, started) = source(vec![]).await;
        let guard = reply.write().await;
        let (whitelist, actor) = WhitelistActor::new(Some([peer].into()));
        let task = tokio::spawn(actor.run(Client::new(), url, REFRESH_INTERVAL));
        tokio::time::timeout(Duration::from_secs(1), started.notified())
            .await
            .unwrap();
        assert!(
            tokio::time::timeout(Duration::from_secs(1), whitelist.contains(&peer))
                .await
                .unwrap()
                .unwrap()
        );
        drop(whitelist);
        tokio::time::timeout(Duration::from_secs(1), task)
            .await
            .unwrap()
            .unwrap();
        drop(guard);
    }

    #[tokio::test]
    async fn startup_outage_keeps_stored_peers_admitted_but_blocks_new_peers() {
        let key = Keypair::generate_ed25519();
        let peer = key.public().to_peer_id();
        let newcomer = Keypair::generate_ed25519();
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("sync.sqlite3");
        let path = path.to_str().unwrap();
        let state = crate::open_database(path, Whitelist::from_peers([peer].into()), 100)
            .await
            .unwrap();
        let upload = |key: &Keypair| {
            let blob = b"ciphertext";
            Request::post(format!("/v1/{}", key.public().to_peer_id()))
                .body(Body::from(
                    [key.sign(blob).unwrap(), blob.to_vec()].concat(),
                ))
                .unwrap()
        };
        assert_eq!(
            crate::app(state.clone())
                .oneshot(upload(&key))
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
        state.database.close().await;
        let (url, reply, _) = source(vec![]).await;
        *reply.write().await = (StatusCode::BAD_GATEWAY, vec![]);
        let whitelist = Whitelist::spawn(url.as_str()).await.unwrap();
        let state = crate::open_database(path, whitelist, 100).await.unwrap();
        let router = crate::app(state);
        assert_eq!(
            router.clone().oneshot(upload(&key)).await.unwrap().status(),
            StatusCode::OK
        );
        assert_eq!(
            router
                .clone()
                .oneshot(upload(&newcomer))
                .await
                .unwrap()
                .status(),
            StatusCode::SERVICE_UNAVAILABLE
        );
        let read = Request::get(format!("/v1/{peer}?after=0"))
            .body(Body::empty())
            .unwrap();
        let response = router.oneshot(read).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), 1024)
            .await
            .unwrap();
        assert_eq!(
            serde_json::from_slice::<Vec<crate::StoredBlob>>(&body)
                .unwrap()
                .len(),
            2
        );
    }
}
