use crate::document::Document;
use anyhow::{bail, Context, Result};
use automerge::ActorId;
use bdk_wallet::bitcoin::Network;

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
    Document::open(&file, actor)
        .await
        .with_context(|| format!("Could not open the swap document {file}"))
}

fn open_document(file: &str) -> Result<Option<Document>> {
    if !crate::open_wallet::is_open()? {
        return Ok(None);
    }

    crate::open_wallet::with_open(|open| {
        let open_file = wallet_file(open.wallet.network()?, open.wallet.fingerprint())?;
        if open_file != file {
            return Ok(None);
        }

        Ok(Some(open.document.clone()))
    })?
}

pub(crate) fn active_wallet() -> Result<Document> {
    crate::open_wallet::with_open(|open| open.document.clone())
}

fn wallet_file(network: Network, fingerprint: &str) -> Result<String> {
    Ok(format!(
        "eigenwallet-browser-swaps-{}-{fingerprint}.automerge",
        network_name(network)?
    ))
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
