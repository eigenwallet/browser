#![recursion_limit = "256"]

use anyhow::{Context, Result, ensure};
use moksha_e2e::firefox::Firefox;
use moksha_e2e::steps::Tabs;
use moksha_e2e::{Run, steps};
use serde_json::{Value, json};
use std::io::Read;
use std::path::Path;
use std::time::Duration;
use swap::asb::FixedRate;
use swap::protocol::alice::{self, AliceState};
use swap_env::env;

const SWAP: Duration = Duration::from_secs(900);

const PAST_SWAPS: Duration = Duration::from_secs(60);

#[tokio::test]
async fn wallet_backup_file() {
    swap_test_harness::setup_test(env::Regtest, None, None, |mut ctx| async move {
        let run = Run::start(
            "wallet_backup_file",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        let (firefox, tabs) = (&run.firefox, &run.tabs);
        steps::keep_swap_data_local(firefox, tabs).await?;
        let phrase = steps::create_wallet_with_phrase(firefox, tabs).await?;

        let btc = ctx.btc_amount();
        let funding = btc * 10;
        run.deposit(&ctx, btc, funding).await?;
        let swap = run.approve_offer(&mut ctx).await?;
        let swap_id = swap.swap_id.to_string();
        let (alice, ()) = tokio::try_join!(
            async { alice::run(swap, FixedRate::default()).await },
            steps::wait_for_result(firefox, tabs, "Completed", SWAP),
        )?;
        ensure!(
            matches!(alice, AliceState::BtcRedeemed),
            "Alice ended in {alice} rather than redeeming"
        );

        let balance =
            steps::wait_for_balance(firefox, tabs, (funding - btc)..=(funding - btc / 2)).await?;
        let swaps = past_swaps(firefox, tabs, &swap_id).await?;
        let (_, row) = swaps
            .iter()
            .find(|(id, _)| *id == swap_id)
            .context("The past swaps lost the swap of the maker")?;
        ensure!(
            row.contains("Swap complete"),
            "The past swap {swap_id} shows {row:?} rather than a complete swap"
        );

        let backup = steps::download_backup(firefox, tabs).await?;
        check_backup(&backup, &phrase)?;

        let (fresh, fresh_tabs) = run
            .open_second_browser("restored", &ctx.esplora_url(), &ctx.monerod_url())
            .await?;
        steps::keep_swap_data_local(&fresh, &fresh_tabs).await?;
        let carried = fresh
            .output()
            .join(backup.file_name().context("The backup file has no name")?);
        std::fs::rename(&backup, &carried).with_context(|| {
            format!(
                "Could not move {} to {}",
                backup.display(),
                carried.display()
            )
        })?;
        steps::restore_backup(&fresh, &fresh_tabs, &carried).await?;

        steps::wait_for_balance(&fresh, &fresh_tabs, balance..=balance).await?;
        let restored = past_swaps(&fresh, &fresh_tabs, &swap_id).await?;
        ensure!(
            restored == swaps,
            "The restored wallet shows the past swaps {restored:?} rather than {swaps:?}"
        );

        Ok(())
    })
    .await;
}

async fn past_swaps(
    firefox: &Firefox,
    tabs: &Tabs,
    swap_id: &str,
) -> Result<Vec<(String, String)>> {
    firefox.switch_to(&tabs.wallet).await?;
    firefox
        .script("location.hash = 'history';", json!([]))
        .await?;

    let rows = firefox
        .wait_until(
            &format!("Past swaps to list {swap_id}"),
            PAST_SWAPS,
            "const rows = [];
             for (const row of document.querySelectorAll('[data-testid^=\"past-swap-\"]')) {
                 const id = row.dataset.testid.match(/^past-swap-((?:unreadable-)?[0-9a-f-]{36})$/)?.[1];
                 if (id) rows.push([id, row.innerText.trim()]);
             }
             const swap = document.querySelector(`[data-testid=\"past-swap-${arguments[0]}\"]`);
             if (!swap) return false;
             swap.scrollIntoView({ block: 'center' });
             return rows;",
            json!([swap_id]),
        )
        .await?;
    firefox.screenshot("past-swaps").await?;
    firefox.script("location.hash = '';", json!([])).await?;

    rows.as_array()
        .context("The past swap rows are not an array")?
        .iter()
        .map(|row| {
            let id = row[0].as_str().context("A past swap row has no id")?;
            let text = row[1]
                .as_str()
                .with_context(|| format!("The past swap row {id} has no text"))?;
            Ok((id.to_owned(), text.to_owned()))
        })
        .collect()
}

fn check_backup(backup: &Path, phrase: &str) -> Result<()> {
    let name = backup
        .file_name()
        .and_then(|name| name.to_str())
        .context("The backup file has no UTF-8 name")?;
    let patches: usize = name
        .strip_prefix("eigenwallet-regtest-")
        .and_then(|name| name.strip_suffix(".zip"))
        .and_then(|name| name.rsplit_once("-r"))
        .context("The backup file name is not eigenwallet-regtest-<date>-r<count>.zip")
        .and_then(|(_, count)| count.parse().context("The patch count is not a number"))
        .with_context(|| format!("The backup file is called {name}"))?;

    let file = std::fs::File::open(backup)
        .with_context(|| format!("Could not open {}", backup.display()))?;
    let mut zip = zip::ZipArchive::new(file).context("The backup file is not a ZIP file")?;

    let seed = entry(&mut zip, "seed.txt")?;
    ensure!(
        String::from_utf8(seed).context("seed.txt is not UTF-8")? == phrase,
        "seed.txt does not hold the recovery phrase that the setup wizard showed"
    );

    let metadata: Value = serde_json::from_slice(&entry(&mut zip, "metadata.json")?)
        .context("metadata.json is not JSON")?;
    ensure!(
        metadata["network"] == "regtest",
        "metadata.json names the network {}",
        metadata["network"]
    );
    let heads = metadata["heads"]
        .as_array()
        .context("metadata.json has no heads")?;
    ensure!(!heads.is_empty(), "metadata.json has no heads");

    let mut names: Vec<_> = zip.file_names().map(str::to_owned).collect();
    names.sort();
    let mut expected: Vec<_> = ["seed.txt".to_owned(), "metadata.json".to_owned()]
        .into_iter()
        .chain((1..=patches).map(|number| format!("patches/{number}.bin")))
        .collect();
    expected.sort();
    ensure!(
        patches > 0 && names == expected,
        "The backup holds {names:?} rather than the seed, the metadata and {patches} patches"
    );

    Ok(())
}

fn entry(zip: &mut zip::ZipArchive<std::fs::File>, name: &str) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    zip.by_name(name)
        .with_context(|| format!("The backup has no {name}"))?
        .read_to_end(&mut bytes)
        .with_context(|| format!("Could not read {name} in the backup"))?;
    Ok(bytes)
}
