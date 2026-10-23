use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use clap::{Parser, Subcommand};
use moksha_orchestrator::compose::{
    LOKI_TOKEN_SECRET, PROMTAIL_CONFIG_FILE, SECRETS_DIR, SYNC_TOKEN_SECRET, TUNNEL_TOKEN_SECRET,
    WEB_PORT, render, render_promtail,
};
use moksha_orchestrator::config::Config;
use moksha_orchestrator::images::{COMMIT, VERSION};
#[cfg(test)]
use tempfile as _;

const CONFIG_TEMPLATE: &str = include_str!("../config.example.toml");

#[derive(Parser)]
#[command(name = "moksha-orchestrator", version = VERSION)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    Init {
        #[arg(long, default_value = "config.toml")]
        config: PathBuf,
    },
    Generate {
        #[arg(long, default_value = "config.toml")]
        config: PathBuf,
        #[arg(long, default_value = "deploy")]
        out: PathBuf,
    },
}

fn main() -> Result<()> {
    match Cli::parse().command {
        Command::Init { config } => init(&config),
        Command::Generate { config, out } => generate(&config, &out),
    }
}

fn init(path: &Path) -> Result<()> {
    if path.exists() {
        bail!("{} already exists; not overwriting it", path.display());
    }
    write_private(path, CONFIG_TEMPLATE, 0o600)?;
    println!(
        "Wrote {}. Fill it in, then run `moksha-orchestrator generate`.",
        path.display()
    );
    Ok(())
}

fn generate(config_path: &Path, out: &Path) -> Result<()> {
    warn_if_readable_by_others(config_path)?;
    let config = Config::load(config_path)?;
    let github_token = &config.source.github_token;
    let tunnel_token = &config.cloudflare.tunnel_token;
    let compose = render(&config, COMMIT)?;

    std::fs::create_dir_all(out).with_context(|| format!("Could not create {}", out.display()))?;
    std::fs::write(out.join("docker-compose.yml"), &compose)
        .context("Could not write docker-compose.yml")?;
    write_private(
        &out.join(".env"),
        &format!("GITHUB_TOKEN={github_token}\n"),
        0o600,
    )?;

    let secrets = out.join(SECRETS_DIR);
    std::fs::create_dir_all(&secrets)?;
    std::fs::set_permissions(&secrets, std::fs::Permissions::from_mode(0o700))?;
    write_private(&secrets.join(TUNNEL_TOKEN_SECRET), tunnel_token, 0o644)?;
    if let Some(token) = &config.sync_server.trusted_peers_token {
        write_private(&secrets.join(SYNC_TOKEN_SECRET), token, 0o644)?;
    }
    if let Some(promtail) = &config.promtail {
        std::fs::write(
            out.join(PROMTAIL_CONFIG_FILE),
            render_promtail(promtail, config.page.network),
        )
        .context("Could not write promtail.yml")?;
        write_private(
            &secrets.join(LOKI_TOKEN_SECRET),
            &promtail.loki_push_token,
            0o644,
        )?;
    }

    let hostname = &config.page.hostname;
    let network = config.page.network.as_str();
    println!(
        "Wrote {out}/docker-compose.yml, .env and {SECRETS_DIR}/ for commit {COMMIT}.

Next:
  1. In the Cloudflare dashboard, give the tunnel the public hostname
       {hostname} -> http://web:{WEB_PORT}
  2. cd {out} && docker compose up --build -d
  3. docker compose logs -f cloudflared

The page is then at https://{hostname}/ and its sync server at
https://{hostname}/sync/. The Compose project is moksha-{network}; the sync
data lives in its volume moksha-{network}_sync-data.
To update after a new orchestrator release:
  moksha-orchestrator generate && cd {out} && docker compose build && docker compose up -d",
        out = out.display(),
    );
    Ok(())
}

fn write_private(path: &Path, contents: &str, mode: u32) -> Result<()> {
    std::fs::write(path, contents)
        .with_context(|| format!("Could not write {}", path.display()))?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
        .with_context(|| format!("Could not set permissions on {}", path.display()))
}

fn warn_if_readable_by_others(path: &Path) -> Result<()> {
    let mode = std::fs::metadata(path)
        .with_context(|| format!("Could not read {}", path.display()))?
        .permissions()
        .mode();
    if mode & 0o077 != 0 {
        eprintln!(
            "warning: {} is readable by other users (mode {:o}); it holds tokens, chmod 600 it",
            path.display(),
            mode & 0o777
        );
    }
    Ok(())
}
