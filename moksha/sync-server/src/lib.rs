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

mod whitelist;
pub use whitelist::Whitelist;

use clap as _;
use tracing_subscriber as _;

const SIGNATURE_LEN: usize = 64;
const MAX_BODY_LEN: usize = 1024 * 1024;
pub const DEFAULT_MAX_PEER_BYTES: i64 = 10_000_000;

#[derive(Clone)]
pub struct AppState {
    database: SqlitePool,
    whitelist: Whitelist,
    max_peer_bytes: i64,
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
    whitelist: Whitelist,
    max_peer_bytes: i64,
) -> Result<AppState> {
    anyhow::ensure!(
        max_peer_bytes > 0,
        "The peer storage limit must be positive"
    );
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

    Ok(AppState {
        database,
        whitelist,
        max_peer_bytes,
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
    let has_stored_data = sqlx::query_scalar!(
        r#"SELECT EXISTS(SELECT 1 FROM sync_blobs WHERE peer_id = ?1) AS "stored!: bool""#,
        peer_id,
    )
    .fetch_one(&state.database)
    .await
    .map_err(ApiError::internal)?;
    if !has_stored_data
        && !state.whitelist.contains(&verified).await.map_err(|error| {
            tracing::warn!(%error, "Cannot authorize sync upload");
            ApiError::PeerListUnavailable
        })?
    {
        return Err(ApiError::Forbidden);
    }
    let blob_id = blob_id(blob);
    let created_at_ms = now_millis().map_err(ApiError::internal)?;

    let seq = sqlx::query_scalar!(
        r#"INSERT INTO sync_blobs (peer_id, seq, blob_id, blob, created_at_ms)
           SELECT ?1, COALESCE(MAX(seq), 0) + 1, ?2, ?3, ?4
           FROM sync_blobs WHERE peer_id = ?1
           HAVING COALESCE(SUM(length(blob)), 0) + length(?3) <= ?5
           RETURNING seq AS "seq!: i64""#,
        peer_id,
        blob_id,
        blob,
        created_at_ms,
        state.max_peer_bytes,
    )
    .fetch_optional(&state.database)
    .await
    .map_err(ApiError::internal)?
    .ok_or(ApiError::QuotaExceeded)?;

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
    Forbidden,
    PeerListUnavailable,
    QuotaExceeded,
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
            Self::Forbidden => {
                (StatusCode::FORBIDDEN, "The peer is not on the whitelist").into_response()
            }
            Self::PeerListUnavailable => (
                StatusCode::SERVICE_UNAVAILABLE,
                "The whitelist is unavailable",
            )
                .into_response(),
            Self::QuotaExceeded => (
                StatusCode::PAYLOAD_TOO_LARGE,
                "The peer storage limit has been reached",
            )
                .into_response(),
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
    use super::{StoredBlob, Whitelist, app, blob_id, open_database};
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use http_body_util::BodyExt as _;
    use libp2p_identity::Keypair;
    use tower::ServiceExt as _;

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
    async fn an_unlisted_peer_cannot_write_with_a_valid_signature() {
        let (router, _, _) = test_app().await;
        let key = Keypair::generate_ed25519();
        let peer = key.public().to_peer_id().to_string();
        let response = router
            .clone()
            .oneshot(post(&key, &peer, b"ciphertext"))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        assert!(get(router, &peer, 0).await.is_empty());
    }

    #[tokio::test]
    async fn stored_peers_remain_admitted_after_restart_and_omission_but_keep_signature_and_quota_checks()
     {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("sync.sqlite3");
        let path = path.to_str().unwrap();
        let key = Keypair::generate_ed25519();
        let peer = key.public().to_peer_id();
        let state = open_database(path, Whitelist::from_peers([peer].into()), 6)
            .await
            .unwrap();
        let peer = peer.to_string();
        assert_eq!(
            app(state.clone())
                .oneshot(post(&key, &peer, b"abc"))
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
        state.database.close().await;
        let state = open_database(path, Whitelist::from_peers(Default::default()), 6)
            .await
            .unwrap();
        let router = app(state);
        let other = Keypair::generate_ed25519();
        assert_eq!(
            router
                .clone()
                .oneshot(post(
                    &other,
                    &other.public().to_peer_id().to_string(),
                    b"abc"
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            router
                .clone()
                .oneshot(post(&other, &peer, b"abc"))
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            router
                .clone()
                .oneshot(post(&key, &peer, b"abc"))
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
        assert_eq!(
            router
                .oneshot(post(&key, &peer, b"x"))
                .await
                .unwrap()
                .status(),
            StatusCode::PAYLOAD_TOO_LARGE
        );
    }

    #[tokio::test]
    async fn rejects_nonpositive_storage_limits() {
        for limit in [0, -1] {
            assert!(
                open_database(":memory:", Whitelist::Bypassed, limit)
                    .await
                    .is_err()
            );
        }
    }

    #[tokio::test]
    async fn quota_survives_restart_and_serializes_independent_writers() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("sync.sqlite3");
        let path = path.to_str().unwrap();
        let key = Keypair::generate_ed25519();
        let other = Keypair::generate_ed25519();
        let peer = key.public().to_peer_id();
        let allowed = Whitelist::from_peers([peer, other.public().to_peer_id()].into());
        let peer = peer.to_string();
        let state = open_database(path, allowed.clone(), 17).await.unwrap();
        sqlx::query("INSERT INTO sync_blobs VALUES (?1, 1, ?2, zeroblob(?3), 0)")
            .bind(&peer)
            .bind("00".repeat(32))
            .bind(17 - 3)
            .execute(&state.database)
            .await
            .unwrap();
        state.database.close().await;
        let first = open_database(path, allowed.clone(), 17).await.unwrap();
        let second = open_database(path, allowed, 17).await.unwrap();
        let router = app(first.clone());
        let (a, b) = tokio::join!(
            router.clone().oneshot(post(&key, &peer, b"abc")),
            app(second).oneshot(post(&key, &peer, b"abc")),
        );
        let statuses = [a.unwrap().status(), b.unwrap().status()];
        assert!(statuses.contains(&StatusCode::OK));
        assert!(statuses.contains(&StatusCode::PAYLOAD_TOO_LARGE));
        let (size, rows, seq): (i64, i64, i64) = sqlx::query_as(
            "SELECT SUM(length(blob)), COUNT(*), MAX(seq) FROM sync_blobs WHERE peer_id = ?1",
        )
        .bind(&peer)
        .fetch_one(&first.database)
        .await
        .unwrap();
        assert_eq!((size, rows, seq), (17, 2, 2));
        let response = router
            .clone()
            .oneshot(post(&key, &peer, b"x"))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
        let other_peer = other.public().to_peer_id().to_string();
        let response = router
            .oneshot(post(&other, &other_peer, b"abc"))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn the_request_limit_still_includes_the_signature() {
        let (router, key, peer) = test_app().await;
        let blob = vec![0; super::MAX_BODY_LEN - super::SIGNATURE_LEN];
        let response = router
            .clone()
            .oneshot(post(&key, &peer, &blob))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let oversized = vec![0; blob.len() + 1];
        let response = router
            .clone()
            .oneshot(post(&key, &peer, &oversized))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(get(router, &peer, 0).await.len(), 1);
    }

    #[tokio::test]
    async fn bypass_keeps_signature_checks_and_the_storage_quota() {
        let state = open_database(
            ":memory:",
            Whitelist::Bypassed,
            super::DEFAULT_MAX_PEER_BYTES,
        )
        .await
        .unwrap();
        let key = Keypair::generate_ed25519();
        let peer = key.public().to_peer_id().to_string();
        let router = app(state.clone());
        let response = router
            .clone()
            .oneshot(post(&key, &peer, b"allowed without a whitelist"))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let wrong = Keypair::generate_ed25519();
        let response = router
            .clone()
            .oneshot(post(&wrong, &peer, b"bad signature"))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        sqlx::query("UPDATE sync_blobs SET blob = zeroblob(?1) WHERE peer_id = ?2")
            .bind(super::DEFAULT_MAX_PEER_BYTES)
            .bind(&peer)
            .execute(&state.database)
            .await
            .unwrap();
        let response = router
            .oneshot(post(&key, &peer, b"over quota"))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    }

    async fn test_app() -> (axum::Router, Keypair, String) {
        let key = Keypair::generate_ed25519();
        let peer = key.public().to_peer_id();
        let whitelist = Whitelist::from_peers([peer].into());
        let state = open_database(":memory:", whitelist, super::DEFAULT_MAX_PEER_BYTES)
            .await
            .expect("open database");
        (app(state), key, peer.to_string())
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
