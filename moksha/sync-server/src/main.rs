use anyhow::{Context, Result};

const DEFAULT_BIND_ADDRESS: &str = "127.0.0.1:8110";
const DEFAULT_DATABASE_PATH: &str = "moksha-sync.sqlite3";

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .init();

    let bind_address = env("MOKSHA_SYNC_BIND_ADDRESS", DEFAULT_BIND_ADDRESS);
    let database_path = env("MOKSHA_SYNC_DATABASE", DEFAULT_DATABASE_PATH);
    let trusted_peers = moksha_sync_server::TrustedPeerConfig::from_env()?;
    if trusted_peers.is_none() {
        tracing::info!(
            "Storing peers are not registered on the trusted-peer list; set {} to switch that on",
            moksha_sync_server::TOKEN_VARIABLE
        );
    }

    let state = moksha_sync_server::open_database(&database_path, trusted_peers).await?;
    let listener = tokio::net::TcpListener::bind(&bind_address)
        .await
        .with_context(|| format!("Could not bind sync server to {bind_address}"))?;

    tracing::info!(%bind_address, %database_path, "Sync server listening");
    axum::serve(listener, moksha_sync_server::app(state))
        .await
        .context("The sync server stopped")
}

fn env(name: &str, default: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| default.to_owned())
}
