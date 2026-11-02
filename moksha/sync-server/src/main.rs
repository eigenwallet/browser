use anyhow::{Context, Result};
use clap::Parser;

#[derive(Parser)]
struct Args {
    #[arg(long)]
    dangerously_bypass_whitelist: bool,
}

const DEFAULT_BIND_ADDRESS: &str = "127.0.0.1:8110";
const DEFAULT_DATABASE_PATH: &str = "moksha-sync.sqlite3";

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .init();

    let bind_address = env("MOKSHA_SYNC_BIND_ADDRESS", DEFAULT_BIND_ADDRESS);
    let database_path = env("MOKSHA_SYNC_DATABASE", DEFAULT_DATABASE_PATH);
    let args = Args::parse();
    let whitelist = if args.dangerously_bypass_whitelist {
        tracing::warn!("Whitelist bypassed: accepting uploads from any peer");
        moksha_sync_server::Whitelist::Bypassed
    } else {
        let url = std::env::var("MOKSHA_SYNC_WHITELIST_URL")
            .context("MOKSHA_SYNC_WHITELIST_URL is required unless the whitelist is bypassed")?;
        moksha_sync_server::Whitelist::spawn(&url).await?
    };
    let max_peer_bytes = match std::env::var("MOKSHA_SYNC_MAX_PEER_BYTES") {
        Ok(value) => value
            .parse()
            .context("Invalid MOKSHA_SYNC_MAX_PEER_BYTES")?,
        Err(std::env::VarError::NotPresent) => moksha_sync_server::DEFAULT_MAX_PEER_BYTES,
        Err(error) => return Err(error).context("Invalid MOKSHA_SYNC_MAX_PEER_BYTES"),
    };
    let state =
        moksha_sync_server::open_database(&database_path, whitelist, max_peer_bytes).await?;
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
