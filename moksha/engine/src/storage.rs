use crate::document::Document;
use anyhow::{bail, Context, Result};
use automerge::ActorId;
use bdk_wallet::bitcoin::Network;
use std::cell::RefCell;

thread_local! {
    static ACTIVE_WALLET: RefCell<Option<(String, Document)>> = const { RefCell::new(None) };
}

pub(crate) async fn open_wallet(
    network: Network,
    fingerprint: &str,
    actor: ActorId,
) -> Result<Document> {
    let file = wallet_file(network, fingerprint)?;
    let document = open_wallet_document(network, fingerprint, actor).await?;
    ACTIVE_WALLET.with(|slot| slot.borrow_mut().replace((file, document.clone())));

    Ok(document)
}

pub(crate) async fn open_wallet_document(
    network: Network,
    fingerprint: &str,
    actor: ActorId,
) -> Result<Document> {
    let file = wallet_file(network, fingerprint)?;
    if let Some(document) = ACTIVE_WALLET.with(|slot| {
        slot.borrow()
            .as_ref()
            .filter(|(active, _)| active == &file)
            .map(|(_, document)| document.clone())
    }) {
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

pub(crate) fn active_wallet() -> Result<Document> {
    ACTIVE_WALLET
        .with(|slot| slot.borrow().as_ref().map(|(_, document)| document.clone()))
        .context("No swap document is open")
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
