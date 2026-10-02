use std::{
    str::FromStr,
    time::{SystemTime, UNIX_EPOCH},
};

use anyhow::{Context, Result};
use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::post,
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use libp2p_identity::{PeerId, PublicKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{
    SqlitePool,
    sqlite::{SqliteConnectOptions, SqlitePoolOptions},
};
use tower_http::cors::CorsLayer;

mod trusted_peers;
pub use trusted_peers::{TOKEN_VARIABLE, TrustedPeerConfig, TrustedPeers};

use tracing_subscriber as _;

const SIGNATURE_LEN: usize = 64;
const MAX_BODY_LEN: usize = 1024 * 1024;

#[derive(Clone)]
pub struct AppState {
    database: SqlitePool,
    trusted_peers: Option<TrustedPeers>,
}

#[derive(Debug, Deserialize)]
struct After {
    after: i64,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct StoredBlob {
    pub seq: i64,
    pub blob: String,
}

#[derive(Debug, Serialize)]
pub struct ListedBlob {
    pub blob_id: String,
    pub size: u64,
    pub created_at_ms: i64,
}

#[derive(Debug, Serialize)]
struct StoredSequence {
    seq: i64,
}

pub async fn open_database(
    path: &str,
    trusted_peers: Option<TrustedPeerConfig>,
) -> Result<AppState> {
    let database = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            SqliteConnectOptions::new()
                .filename(path)
                .create_if_missing(true),
        )
        .await
        .with_context(|| format!("Could not open sync database {path}"))?;
    sqlx::migrate!("./migrations")
        .run(&database)
        .await
        .context("Could not migrate the sync database")?;

    let trusted_peers = if let Some(config) = trusted_peers {
        Some(
            TrustedPeers::spawn(config, database.clone())
                .await
                .context("Could not start the trusted-peer registration")?,
        )
    } else {
        None
    };

    Ok(AppState {
        database,
        trusted_peers,
    })
}

pub fn app(state: AppState) -> Router {
    Router::new()
        .route("/v1/{peer_id}", post(post_blob).get(get_blobs))
        .route("/v1/{peer_id}/list", axum::routing::get(list_blobs))
        .route("/v1/{peer_id}/blob/{blob_id}", axum::routing::get(get_blob))
        .layer(DefaultBodyLimit::max(MAX_BODY_LEN))
        .layer(CorsLayer::permissive())
        .with_state(state)
}

async fn post_blob(
    State(state): State<AppState>,
    Path(peer_id): Path<String>,
    body: Bytes,
) -> Result<Json<StoredSequence>, ApiError> {
    let Some((signature, blob)) = body.split_at_checked(SIGNATURE_LEN) else {
        return Err(ApiError::BadRequest(
            "The body must contain a 64-byte signature followed by ciphertext",
        ));
    };
    if blob.is_empty() {
        return Err(ApiError::BadRequest("The ciphertext is empty"));
    }

    let verified = verify(&peer_id, signature, blob)?;
    let blob_id = blob_id(blob);
    let created_at_ms = now_millis().map_err(ApiError::internal)?;

    let seq = sqlx::query_scalar!(
        r#"INSERT INTO sync_blobs (peer_id, seq, blob_id, blob, created_at_ms)
           SELECT ?1, COALESCE(MAX(seq), 0) + 1, ?2, ?3, ?4
           FROM sync_blobs WHERE peer_id = ?1
           RETURNING seq AS "seq!: i64""#,
        peer_id,
        blob_id,
        blob,
        created_at_ms,
    )
    .fetch_one(&state.database)
    .await
    .map_err(ApiError::internal)?;

    if let Some(trusted_peers) = &state.trusted_peers {
        trusted_peers.record(verified);
    }

    Ok(Json(StoredSequence { seq }))
}

async fn get_blobs(
    State(state): State<AppState>,
    Path(peer_id): Path<String>,
    Query(After { after }): Query<After>,
) -> Result<Json<Vec<StoredBlob>>, ApiError> {
    PeerId::from_str(&peer_id)
        .map_err(|_| ApiError::BadRequest("The path does not contain a valid peer id"))?;
    if after < 0 {
        return Err(ApiError::BadRequest("after must not be negative"));
    }

    let blobs = sqlx::query!(
        "SELECT seq, blob FROM sync_blobs WHERE peer_id = ?1 AND seq > ?2 ORDER BY seq ASC",
        peer_id,
        after,
    )
    .fetch_all(&state.database)
    .await
    .map_err(ApiError::internal)?
    .into_iter()
    .map(|row| StoredBlob {
        seq: row.seq,
        blob: STANDARD.encode(row.blob),
    })
    .collect();

    Ok(Json(blobs))
}

async fn list_blobs(
    State(state): State<AppState>,
    Path(peer_id): Path<String>,
) -> Result<Json<Vec<ListedBlob>>, ApiError> {
    PeerId::from_str(&peer_id)
        .map_err(|_| ApiError::BadRequest("The path does not contain a valid peer id"))?;

    let blobs = sqlx::query!(
        r#"SELECT blob_id, length(blob) AS "size!: i64",
                  MIN(created_at_ms) AS "created_at_ms!: i64"
           FROM sync_blobs WHERE peer_id = ?1
           GROUP BY blob_id ORDER BY MIN(created_at_ms), blob_id"#,
        peer_id,
    )
    .fetch_all(&state.database)
    .await
    .map_err(ApiError::internal)?
    .into_iter()
    .map(|row| {
        Ok(ListedBlob {
            blob_id: row.blob_id,
            size: u64::try_from(row.size).map_err(ApiError::internal)?,
            created_at_ms: row.created_at_ms,
        })
    })
    .collect::<Result<Vec<_>, ApiError>>()?;

    Ok(Json(blobs))
}

async fn get_blob(
    State(state): State<AppState>,
    Path((peer_id, blob_id)): Path<(String, String)>,
) -> Result<Bytes, ApiError> {
    PeerId::from_str(&peer_id)
        .map_err(|_| ApiError::BadRequest("The path does not contain a valid peer id"))?;
    if blob_id.len() != 64
        || !blob_id
            .as_bytes()
            .iter()
            .all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f'))
    {
        return Err(ApiError::BadRequest(
            "The path does not contain a valid blob id",
        ));
    }

    let blob = sqlx::query_scalar!(
        "SELECT blob FROM sync_blobs WHERE peer_id = ?1 AND blob_id = ?2 ORDER BY seq LIMIT 1",
        peer_id,
        blob_id,
    )
    .fetch_optional(&state.database)
    .await
    .map_err(ApiError::internal)?
    .ok_or(ApiError::NotFound)?;

    Ok(Bytes::from(blob))
}

fn blob_id(blob: &[u8]) -> String {
    format!("{:x}", Sha256::digest(blob))
}

fn now_millis() -> Result<i64> {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .context("The server clock is before the Unix epoch")?
        .as_millis();
    i64::try_from(millis).context("The server clock does not fit in milliseconds")
}

fn verify(peer_id: &str, signature: &[u8], blob: &[u8]) -> Result<PeerId, ApiError> {
    let peer_id = PeerId::from_str(peer_id)
        .map_err(|_| ApiError::BadRequest("The path does not contain a valid peer id"))?;
    if peer_id.as_ref().code() != 0 {
        return Err(ApiError::BadRequest(
            "The peer id does not contain an inline public key",
        ));
    }

    let public_key = PublicKey::try_decode_protobuf(peer_id.as_ref().digest())
        .map_err(|_| ApiError::BadRequest("The peer id does not contain a public key"))?
        .try_into_ed25519()
        .map_err(|_| ApiError::BadRequest("The peer id is not an Ed25519 peer id"))?;

    if !public_key.verify(blob, signature) {
        return Err(ApiError::Unauthorized);
    }

    Ok(peer_id)
}

enum ApiError {
    BadRequest(&'static str),
    NotFound,
    Unauthorized,
    Internal(anyhow::Error),
}

impl ApiError {
    fn internal(error: impl Into<anyhow::Error>) -> Self {
        Self::Internal(error.into())
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        match self {
            Self::BadRequest(message) => (StatusCode::BAD_REQUEST, message).into_response(),
            Self::NotFound => StatusCode::NOT_FOUND.into_response(),
            Self::Unauthorized => {
                (StatusCode::UNAUTHORIZED, "The signature is not valid").into_response()
            }
            Self::Internal(error) => {
                tracing::error!(%error, "Sync request failed");
                StatusCode::INTERNAL_SERVER_ERROR.into_response()
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{AppState, StoredBlob, TrustedPeerConfig, app, blob_id, open_database};
    use axum::{
        body::Body,
        extract::State,
        http::{HeaderMap, Request, StatusCode},
    };
    use http_body_util::BodyExt as _;
    use libp2p_identity::Keypair;
    use std::{
        sync::{Arc, Mutex},
        time::Duration,
    };
    use tower::ServiceExt as _;

    const TEST_TOKEN: &str = "not-a-real-token";
    const NEVER: Duration = Duration::from_secs(3600);
    const SOON: Duration = Duration::from_millis(50);

    #[tokio::test]
    async fn a_good_signature_stores_the_blob() {
        let (app, key, peer_id) = test_app().await;
        let blob = b"encrypted changeset";

        let response = app
            .clone()
            .oneshot(post(&key, &peer_id, blob))
            .await
            .expect("post blob");
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(json(response).await, serde_json::json!({ "seq": 1 }));

        let blobs = get(app, &peer_id, 0).await;
        assert_eq!(blobs.len(), 1);
        assert_eq!(blobs[0].seq, 1);
        assert_eq!(blobs[0].blob, "ZW5jcnlwdGVkIGNoYW5nZXNldA==");
    }

    #[tokio::test]
    async fn an_empty_peer_has_an_empty_blob_list() {
        let (app, _, peer_id) = test_app().await;

        assert_eq!(list(app, &peer_id).await, serde_json::json!([]));
    }

    #[tokio::test]
    async fn the_blob_list_contains_metadata_but_no_payload() {
        let (app, key, peer_id) = test_app().await;
        let blob = b"listed ciphertext";
        let response = app
            .clone()
            .oneshot(post(&key, &peer_id, blob))
            .await
            .expect("post blob");
        assert_eq!(response.status(), StatusCode::OK);

        let listed = list(app, &peer_id).await;
        let row = &listed.as_array().expect("list is an array")[0];
        assert_eq!(row["blob_id"], blob_id(blob));
        assert_eq!(row["size"], blob.len());
        assert!(row["created_at_ms"].as_i64().is_some());
        assert!(row.get("blob").is_none());
    }

    #[tokio::test]
    async fn a_blob_can_be_fetched_by_its_id() {
        let (app, key, peer_id) = test_app().await;
        let blob = b"fetched ciphertext";
        let response = app
            .clone()
            .oneshot(post(&key, &peer_id, blob))
            .await
            .expect("post blob");
        assert_eq!(response.status(), StatusCode::OK);

        let response = app
            .oneshot(
                Request::get(format!("/v1/{peer_id}/blob/{}", blob_id(blob)))
                    .body(Body::empty())
                    .expect("get blob request"),
            )
            .await
            .expect("get blob");
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(body(response).await.as_ref(), blob);
    }

    #[tokio::test]
    async fn an_unknown_blob_id_returns_not_found() {
        let (app, _, peer_id) = test_app().await;
        let response = app
            .oneshot(
                Request::get(format!("/v1/{peer_id}/blob/{}", "00".repeat(32)))
                    .body(Body::empty())
                    .expect("get blob request"),
            )
            .await
            .expect("get unknown blob");

        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn a_bad_signature_is_rejected_without_storing() {
        let (app, key, peer_id) = test_app().await;
        let mut request = post(&key, &peer_id, b"encrypted changeset");
        *request.body_mut() = Body::from([vec![0; 64], b"encrypted changeset".to_vec()].concat());

        let response = app.clone().oneshot(request).await.expect("post blob");
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        assert!(get(app, &peer_id, 0).await.is_empty());
    }

    #[tokio::test]
    async fn after_paginates_the_log() {
        let (app, key, peer_id) = test_app().await;
        for blob in [b"one".as_slice(), b"two", b"three"] {
            let response = app
                .clone()
                .oneshot(post(&key, &peer_id, blob))
                .await
                .expect("post blob");
            assert_eq!(response.status(), StatusCode::OK);
        }

        let blobs = get(app, &peer_id, 1).await;
        assert_eq!(
            blobs.iter().map(|blob| blob.seq).collect::<Vec<_>>(),
            [2, 3]
        );
    }

    #[tokio::test]
    async fn posting_the_same_blob_twice_appends_two_rows() {
        let (app, key, peer_id) = test_app().await;
        let blob = b"same ciphertext";

        for expected_seq in [1, 2] {
            let response = app
                .clone()
                .oneshot(post(&key, &peer_id, blob))
                .await
                .expect("post blob");
            assert_eq!(
                json(response).await,
                serde_json::json!({ "seq": expected_seq })
            );
        }

        let blobs = get(app, &peer_id, 0).await;
        assert_eq!(
            blobs.iter().map(|blob| blob.seq).collect::<Vec<_>>(),
            [1, 2]
        );
        assert_eq!(blobs[0].blob, blobs[1].blob);
    }

    #[tokio::test]
    async fn a_registration_batch_stops_at_a_hundred_peers() {
        let (endpoint, registrations) = trusted_peer_api(StatusCode::CREATED).await;
        let (server, _, _, _) = registering_app(":memory:", registering(&endpoint, NEVER)).await;

        for _ in 0..150 {
            let key = Keypair::generate_ed25519();
            let peer_id = key.public().to_peer_id().to_string();
            let response = server
                .clone()
                .oneshot(post(&key, &peer_id, b"encrypted changeset"))
                .await
                .expect("post blob");
            assert_eq!(response.status(), StatusCode::OK);
        }

        let recorded = wait_for_registrations(&registrations, 1).await;
        assert_eq!(recorded.len(), 1);
        assert_eq!(recorded[0].peer_ids.len(), 100);
    }

    #[tokio::test]
    async fn a_peer_is_registered_once_however_often_it_writes() {
        let (endpoint, registrations) = trusted_peer_api(StatusCode::CREATED).await;
        let (server, state, key, peer_id) =
            registering_app(":memory:", registering(&endpoint, SOON)).await;

        for _ in 0..5 {
            let response = server
                .clone()
                .oneshot(post(&key, &peer_id, b"encrypted changeset"))
                .await
                .expect("post blob");
            assert_eq!(response.status(), StatusCode::OK);
        }

        let recorded = wait_for_registrations(&registrations, 1).await;
        assert_eq!(recorded[0].token, format!("Bearer {TEST_TOKEN}"));
        assert_eq!(recorded[0].peer_ids, [peer_id.clone()]);
        assert_eq!(registered_peers(&state).await, [peer_id]);

        tokio::time::sleep(SOON * 10).await;
        assert_eq!(registrations.lock().expect("registration lock").len(), 1);
    }

    #[tokio::test]
    async fn a_restart_does_not_register_a_known_peer_again() {
        let (endpoint, registrations) = trusted_peer_api(StatusCode::CREATED).await;
        let directory = tempfile::tempdir().expect("temporary directory");
        let database = directory.path().join("sync.sqlite3");
        let database = database.to_str().expect("a unicode database path");

        let (server, _, key, peer_id) =
            registering_app(database, registering(&endpoint, SOON)).await;
        let response = server
            .oneshot(post(&key, &peer_id, b"before the restart"))
            .await
            .expect("post blob");
        assert_eq!(response.status(), StatusCode::OK);
        let recorded = wait_for_registrations(&registrations, 1).await;
        assert_eq!(recorded[0].peer_ids, [peer_id.clone()]);

        let state = open_database(database, registering(&endpoint, SOON))
            .await
            .expect("reopen database");
        let response = app(state)
            .oneshot(post(&key, &peer_id, b"after the restart"))
            .await
            .expect("post blob");
        assert_eq!(response.status(), StatusCode::OK);

        tokio::time::sleep(SOON * 10).await;
        assert_eq!(registrations.lock().expect("registration lock").len(), 1);
    }

    #[tokio::test]
    async fn a_rejected_registration_leaves_the_blob_write_alone() {
        let (endpoint, registrations) = trusted_peer_api(StatusCode::UNAUTHORIZED).await;
        let (server, state, key, peer_id) =
            registering_app(":memory:", registering(&endpoint, SOON)).await;

        let response = server
            .clone()
            .oneshot(post(&key, &peer_id, b"encrypted changeset"))
            .await
            .expect("post blob");
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(json(response).await, serde_json::json!({ "seq": 1 }));

        wait_for_registrations(&registrations, 1).await;
        let blobs = get(server, &peer_id, 0).await;
        assert_eq!(blobs.len(), 1);
        assert_eq!(blobs[0].seq, 1);
        assert!(
            registered_peers(&state).await.is_empty(),
            "a refused peer must stay unregistered, so that a restart tries again"
        );
    }

    async fn test_app() -> (axum::Router, Keypair, String) {
        let (server, _, key, peer_id) = registering_app(":memory:", None).await;

        (server, key, peer_id)
    }

    async fn registering_app(
        database: &str,
        trusted_peers: Option<TrustedPeerConfig>,
    ) -> (axum::Router, AppState, Keypair, String) {
        let state = open_database(database, trusted_peers)
            .await
            .expect("open database");
        let key = Keypair::generate_ed25519();
        let peer_id = key.public().to_peer_id().to_string();

        (app(state.clone()), state, key, peer_id)
    }

    fn registering(endpoint: &str, flush_interval: Duration) -> Option<TrustedPeerConfig> {
        Some(TrustedPeerConfig::new(
            endpoint.to_owned(),
            TEST_TOKEN.to_owned(),
            flush_interval,
            Duration::from_millis(200),
        ))
    }

    #[derive(Clone, Debug)]
    struct Registration {
        token: String,
        peer_ids: Vec<String>,
    }

    type Registrations = Arc<Mutex<Vec<Registration>>>;

    async fn trusted_peer_api(status: StatusCode) -> (String, Registrations) {
        let registrations: Registrations = Arc::new(Mutex::new(Vec::new()));
        let router = axum::Router::new()
            .route("/api/peers", axum::routing::post(record_registration))
            .with_state((registrations.clone(), status));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind the trusted-peer API");
        let address = listener.local_addr().expect("trusted-peer API address");
        tokio::spawn(async move {
            axum::serve(listener, router)
                .await
                .expect("serve the trusted-peer API");
        });

        (format!("http://{address}/api/peers"), registrations)
    }

    async fn record_registration(
        State((registrations, status)): State<(Registrations, StatusCode)>,
        headers: HeaderMap,
        axum::Json(body): axum::Json<serde_json::Value>,
    ) -> StatusCode {
        let token = headers["authorization"]
            .to_str()
            .expect("an ascii authorization header")
            .to_owned();
        let peer_ids = body["peerIds"]
            .as_array()
            .expect("the request lists peer ids")
            .iter()
            .map(|peer_id| peer_id.as_str().expect("a peer id is a string").to_owned())
            .collect();
        registrations
            .lock()
            .expect("registration lock")
            .push(Registration { token, peer_ids });

        status
    }

    async fn wait_for_registrations(
        registrations: &Registrations,
        count: usize,
    ) -> Vec<Registration> {
        for _ in 0..100 {
            let recorded = registrations.lock().expect("registration lock").clone();
            if recorded.len() >= count {
                return recorded;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }

        panic!("the trusted-peer API did not receive {count} requests");
    }

    async fn registered_peers(state: &AppState) -> Vec<String> {
        sqlx::query_scalar!("SELECT peer_id FROM trusted_peers")
            .fetch_all(&state.database)
            .await
            .expect("read the registered peers")
    }

    fn post(key: &Keypair, peer_id: &str, blob: &[u8]) -> Request<Body> {
        let signature = key.sign(blob).expect("sign blob");
        let body = [signature, blob.to_vec()].concat();

        Request::post(format!("/v1/{peer_id}"))
            .body(Body::from(body))
            .expect("post request")
    }

    async fn get(app: axum::Router, peer_id: &str, after: i64) -> Vec<StoredBlob> {
        let response = app
            .oneshot(
                Request::get(format!("/v1/{peer_id}?after={after}"))
                    .body(Body::empty())
                    .expect("get request"),
            )
            .await
            .expect("get blobs");
        assert_eq!(response.status(), StatusCode::OK);

        serde_json::from_value(json(response).await).expect("decode blobs")
    }

    async fn list(app: axum::Router, peer_id: &str) -> serde_json::Value {
        let response = app
            .oneshot(
                Request::get(format!("/v1/{peer_id}/list"))
                    .body(Body::empty())
                    .expect("list request"),
            )
            .await
            .expect("list blobs");
        assert_eq!(response.status(), StatusCode::OK);

        json(response).await
    }

    async fn body(response: axum::response::Response) -> axum::body::Bytes {
        response
            .into_body()
            .collect()
            .await
            .expect("read body")
            .to_bytes()
    }

    async fn json(response: axum::response::Response) -> serde_json::Value {
        let body = body(response).await;

        serde_json::from_slice(&body).expect("decode json")
    }
}
