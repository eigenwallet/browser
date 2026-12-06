use anyhow::{bail, Context, Result};
use automerge::ActorId;
use bitcoin::Network;
use moksha_store::document::Document;
use moksha_swap_db::AutomergeDatabase;

pub(crate) async fn open_wallet_document(
    network: Network,
    fingerprint: &str,
    actor: ActorId,
) -> Result<Document> {
    let file = wallet_file(network, fingerprint)?;
    if let Some(document) = open_document(&file)? {
        anyhow::ensure!(
            document.actor()? == actor,
            "The active swap document has a different actor id"
        );
        return Ok(document);
    }
    crate::document::open(&file, actor)
        .await
        .with_context(|| format!("Could not open the swap document {file}"))
}

fn open_document(file: &str) -> Result<Option<Document>> {
    if !crate::open_wallet::is_open()? {
        return Ok(None);
    }

    crate::open_wallet::with_open(|open| {
        let open_file = wallet_file(open.bitcoin.network()?, &open.fingerprint)?;
        if open_file != file {
            return Ok(None);
        }

        Ok(Some(open.document.clone()))
    })?
}

pub(crate) fn active_wallet() -> Result<Document> {
    crate::open_wallet::with_open(|open| open.document.clone())
}

pub(crate) fn active_wallet_file() -> Result<String> {
    crate::open_wallet::with_open(|open| wallet_file(open.bitcoin.network()?, &open.fingerprint))?
}

pub(crate) fn swap_database() -> Result<AutomergeDatabase> {
    Ok(AutomergeDatabase::new(active_wallet()?)?)
}

pub(crate) async fn finished_swap_count(network: Network, fingerprint: &str) -> Result<u32> {
    let actor = crate::seeds::actor_id().await?;
    let document = open_wallet_document(network, fingerprint, actor).await?;
    Ok(AutomergeDatabase::new(document)?.finished_swap_count()?)
}

fn wallet_file(network: Network, fingerprint: &str) -> Result<String> {
    Ok(format!(
        "eigenwallet-browser-swaps-{}-{fingerprint}.automerge",
        network_name(network)?
    ))
}

pub(crate) fn bitcoin_cache_key(network: Network, fingerprint: &str) -> Result<String> {
    Ok(format!("bdk-{}-{fingerprint}", network_name(network)?))
}

pub(crate) fn network_name(network: Network) -> Result<&'static str> {
    let name = match network {
        Network::Bitcoin => "mainnet",
        Network::Testnet => "testnet",
        Network::Regtest => "regtest",
        other => bail!("There is no browser storage for {other}"),
    };
    Ok(name)
}

#[cfg(test)]
mod tests;
