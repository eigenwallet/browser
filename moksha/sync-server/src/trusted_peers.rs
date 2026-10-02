use std::{
    collections::HashSet,
    str::FromStr,
    sync::{Arc, Mutex},
    time::Duration,
};

use anyhow::{Context, Result, anyhow, bail};
use backoff::{Error as BackoffError, ExponentialBackoffBuilder};
use libp2p_identity::PeerId;
use reqwest::{Client, StatusCode};
use serde::Serialize;
use sqlx::SqlitePool;
use tokio::{
    sync::mpsc::{self, UnboundedReceiver, UnboundedSender},
    time::{Instant, timeout_at},
};

const ENDPOINT: &str = "https://content.eigenchain.org/api/peers";

const MAX_PEERS_PER_REQUEST: usize = 100;

const FLUSH_INTERVAL: Duration = Duration::from_secs(60);

const RETRY_DEADLINE: Duration = Duration::from_secs(300);

const MAX_RETRY_INTERVAL: Duration = Duration::from_secs(30);

const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

pub const TOKEN_VARIABLE: &str = "MOKSHA_SYNC_TRUSTED_PEERS_TOKEN";

pub const TOKEN_FILE_VARIABLE: &str = "MOKSHA_SYNC_TRUSTED_PEERS_TOKEN_FILE";

fn env_var(name: &str) -> Result<Option<String>> {
    match std::env::var(name) {
        Ok(value) => Ok(Some(value)),
        Err(std::env::VarError::NotPresent) => Ok(None),
        Err(error) => Err(error).with_context(|| format!("{name} is not valid unicode")),
    }
}

#[derive(Clone)]
pub struct TrustedPeerConfig {
    endpoint: String,
    token: String,
    flush_interval: Duration,
    retry_deadline: Duration,
}

impl TrustedPeerConfig {
    pub fn from_env() -> Result<Option<Self>> {
        let inline = env_var(TOKEN_VARIABLE)?;
        let file = env_var(TOKEN_FILE_VARIABLE)?;
        let token = match (inline, file) {
            (None, None) => return Ok(None),
            (Some(_), Some(_)) => bail!("Set {TOKEN_VARIABLE} or {TOKEN_FILE_VARIABLE}, not both"),
            (Some(token), None) => token,
            (None, Some(path)) => std::fs::read_to_string(&path)
                .with_context(|| format!("Could not read {TOKEN_FILE_VARIABLE}={path}"))?
                .trim_end_matches(['\r', '\n'])
                .to_owned(),
        };
        if token.is_empty() {
            bail!(
                "The trusted-peer token is empty; unset {TOKEN_VARIABLE} to run without trusted-peer registration"
            );
        }

        Ok(Some(Self::new(
            ENDPOINT.to_owned(),
            token,
            FLUSH_INTERVAL,
            RETRY_DEADLINE,
        )))
    }

    pub fn new(
        endpoint: String,
        token: String,
        flush_interval: Duration,
        retry_deadline: Duration,
    ) -> Self {
        Self {
            endpoint,
            token,
            flush_interval,
            retry_deadline,
        }
    }
}

impl std::fmt::Debug for TrustedPeerConfig {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("TrustedPeerConfig")
            .field("endpoint", &self.endpoint)
            .field("token", &"<redacted>")
            .field("flush_interval", &self.flush_interval)
            .field("retry_deadline", &self.retry_deadline)
            .finish()
    }
}

#[derive(Clone)]
pub struct TrustedPeers {
    handed_over: Arc<Mutex<HashSet<PeerId>>>,
    sender: UnboundedSender<PeerId>,
}

impl TrustedPeers {
    pub async fn spawn(config: TrustedPeerConfig, database: SqlitePool) -> Result<Self> {
        let client = client().context("Could not build the trusted-peer API client")?;
        let registered = registered_peers(&database)
            .await
            .context("Could not read the registered peers")?;
        tracing::info!(
            registered = registered.len(),
            endpoint = %config.endpoint,
            "Registering storing peers on the trusted-peer list"
        );

        let (sender, receiver) = mpsc::unbounded_channel();
        tokio::spawn(run(config, client, database, receiver));

        Ok(Self {
            handed_over: Arc::new(Mutex::new(registered)),
            sender,
        })
    }

    pub fn record(&self, peer_id: PeerId) {
        let Ok(mut handed_over) = self.handed_over.lock() else {
            tracing::error!(%peer_id, "The trusted-peer set lock is poisoned, not registering");
            return;
        };
        if !handed_over.insert(peer_id) {
            return;
        }
        drop(handed_over);

        if let Err(error) = self.sender.send(peer_id) {
            tracing::error!(%error, %peer_id, "The trusted-peer registration task is gone");
        }
    }
}

fn client() -> Result<Client> {
    Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .build()
        .context("Could not build an HTTP client")
}

async fn run(
    config: TrustedPeerConfig,
    client: Client,
    database: SqlitePool,
    mut receiver: UnboundedReceiver<PeerId>,
) {
    while let Some(first) = receiver.recv().await {
        let mut batch = vec![first];
        let deadline = Instant::now() + config.flush_interval;

        while batch.len() < MAX_PEERS_PER_REQUEST {
            let Ok(Some(peer_id)) = timeout_at(deadline, receiver.recv()).await else {
                break;
            };
            batch.push(peer_id);
        }

        flush(&config, &client, &database, &batch).await;
    }
}

async fn flush(
    config: &TrustedPeerConfig,
    client: &Client,
    database: &SqlitePool,
    batch: &[PeerId],
) {
    match register(config, client, batch).await {
        Ok(status) => {
            tracing::info!(
                peers = batch.len(),
                %status,
                "Registered peers on the trusted-peer list"
            );
            if let Err(error) = remember(database, batch).await {
                tracing::error!(
                    ?error,
                    "Could not store the registered peers, they will be registered again after a restart"
                );
            }
        }
        Err(error) => tracing::error!(
            ?error,
            peers = batch.len(),
            "Could not register peers on the trusted-peer list, \
             they will be attempted again after a restart"
        ),
    }
}

async fn register(
    config: &TrustedPeerConfig,
    client: &Client,
    batch: &[PeerId],
) -> Result<StatusCode> {
    let request = PeerIds {
        peer_ids: batch.iter().map(PeerId::to_string).collect(),
    };
    let backoff = ExponentialBackoffBuilder::new()
        .with_max_interval(MAX_RETRY_INTERVAL)
        .with_max_elapsed_time(Some(config.retry_deadline))
        .build();

    backoff::future::retry_notify(
        backoff,
        || attempt(config, client, &request),
        |error, next: Duration| {
            tracing::warn!(
                ?error,
                "Could not reach the trusted-peer API, retrying in {} seconds",
                next.as_secs()
            );
        },
    )
    .await
}

async fn attempt(
    config: &TrustedPeerConfig,
    client: &Client,
    request: &PeerIds,
) -> Result<StatusCode, BackoffError<anyhow::Error>> {
    let response = client
        .post(&config.endpoint)
        .bearer_auth(&config.token)
        .json(request)
        .send()
        .await
        .context("Could not reach the trusted-peer API")
        .map_err(BackoffError::transient)?;

    let status = response.status();
    if status.is_success() {
        return Ok(status);
    }

    let detail = match response.text().await {
        Ok(detail) => detail,
        Err(error) => format!("its answer could not be read: {error}"),
    };
    let error = anyhow!("The trusted-peer API answered {status}: {detail}");

    if status.is_server_error() || status == StatusCode::TOO_MANY_REQUESTS {
        return Err(BackoffError::transient(error));
    }

    Err(BackoffError::permanent(error.context(
        "The trusted-peer API rejected the request, which means the token or the peer ids are wrong",
    )))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PeerIds {
    peer_ids: Vec<String>,
}

async fn registered_peers(database: &SqlitePool) -> Result<HashSet<PeerId>> {
    sqlx::query_scalar!("SELECT peer_id FROM trusted_peers")
        .fetch_all(database)
        .await?
        .into_iter()
        .map(|peer_id| {
            PeerId::from_str(&peer_id).with_context(|| {
                format!("The database holds an invalid registered peer id {peer_id}")
            })
        })
        .collect()
}

async fn remember(database: &SqlitePool, batch: &[PeerId]) -> Result<()> {
    let registered_at_ms = crate::now_millis()?;
    let mut transaction = database.begin().await?;
    for peer_id in batch {
        let peer_id = peer_id.to_string();
        sqlx::query!(
            "INSERT OR IGNORE INTO trusted_peers (peer_id, registered_at_ms) VALUES (?1, ?2)",
            peer_id,
            registered_at_ms,
        )
        .execute(&mut *transaction)
        .await?;
    }
    transaction.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        ENDPOINT, FLUSH_INTERVAL, RETRY_DEADLINE, TOKEN_VARIABLE, TrustedPeerConfig, client,
        register,
    };
    use libp2p_identity::Keypair;
    use reqwest::StatusCode;
    use std::time::Duration;

    #[test]
    fn the_configuration_does_not_print_its_token() {
        let config = TrustedPeerConfig::new(
            ENDPOINT.to_owned(),
            "a-secret-token".to_owned(),
            FLUSH_INTERVAL,
            RETRY_DEADLINE,
        );

        let printed = format!("{config:?}");
        assert!(!printed.contains("a-secret-token"), "{printed}");
        assert!(printed.contains(ENDPOINT), "{printed}");
    }

    #[tokio::test]
    #[ignore = "posts a generated peer id to the live eigenchain trusted-peer API"]
    async fn a_generated_peer_id_reaches_the_live_api() {
        let Ok(token) = std::env::var(TOKEN_VARIABLE) else {
            panic!("set {TOKEN_VARIABLE} to the trusted-peer API token to run this test");
        };
        let peer_id = Keypair::generate_ed25519().public().to_peer_id();
        let config =
            TrustedPeerConfig::new(ENDPOINT.to_owned(), token, FLUSH_INTERVAL, Duration::ZERO);

        let status = register(&config, &client().expect("build client"), &[peer_id])
            .await
            .expect("register peer");

        println!("the trusted-peer API answered {status} for {peer_id}");
        assert_eq!(
            status,
            StatusCode::CREATED,
            "a freshly generated peer id must be new to the list"
        );
    }
}
