use crate::esplora;
use anyhow::{bail, Context, Result};
use bdk_wallet::bitcoin::{ScriptBuf, Txid};
use bitcoin_wallet::primitives::{Confirmed, ScriptStatus, Watchable};

const MAX_HISTORY_PAGES: usize = 10;

const HISTORY_PAGE_SIZE: usize = 25;

pub(super) async fn status_of_script(
    client: &esplora::Client,
    tx: &dyn Watchable,
) -> Result<ScriptStatus> {
    let (script, txid) = tx.script_and_txid();

    client
        .call("a script status", esplora::SCRIPT_STATUS, move |backend| {
            let script = script.clone();
            async move { walk_script_history(&backend, &script, txid).await }
        })
        .await
        .with_context(|| format!("Failed to determine the status of {txid}"))
}

async fn walk_script_history(
    client: &esplora::BackendClient,
    script: &ScriptBuf,
    txid: Txid,
) -> Result<ScriptStatus> {
    let mut last_seen = None;
    let mut status = None;

    for _ in 0..MAX_HISTORY_PAGES {
        let page = esplora::script_history(client, script, last_seen)
            .await
            .with_context(|| format!("Failed to fetch the history of the script of {txid}"))?;

        if let Some(entry) = page.iter().find(|entry| entry.txid == txid) {
            status = Some(entry.status.clone());
            break;
        }

        if page.len() < HISTORY_PAGE_SIZE {
            return Ok(ScriptStatus::Unseen);
        }

        let Some(last_confirmed) = page.iter().rev().find(|entry| entry.status.confirmed) else {
            return Ok(ScriptStatus::Unseen);
        };

        last_seen = Some(last_confirmed.txid);
    }

    let Some(status) = status else {
        bail!(
            "Could not determine the status of {txid}: its script has more than {MAX_HISTORY_PAGES} pages of history"
        );
    };

    if !status.confirmed {
        return Ok(ScriptStatus::InMempool);
    }

    let inclusion_height = status
        .block_height
        .with_context(|| format!("esplora called {txid} confirmed but gave no block height"))?;

    let latest_block = esplora::tip_height_of(client)
        .await
        .context("Failed to fetch the chain tip from esplora")?;

    Ok(ScriptStatus::Confirmed(
        Confirmed::from_inclusion_and_latest_block(inclusion_height, latest_block),
    ))
}
