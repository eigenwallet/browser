use crate::channel::pending::await_setup_response;
use crate::open_wallet::WalletSettings;
use crate::seeds::RememberedSeed;
use anyhow::{Context as _, Result};
use bip39::{Language, Mnemonic};
use bitcoin::Network;
use moksha_bitcoin_wallet::SeedOrigin;
use moksha_protocol::{
    Emitter, FinishedSwapCount, RememberedWallet, SeedChoiceError, WalletSetupChoice,
    WalletSetupResponse, WalletSetupRoute, WalletSetupStep,
};

enum SetupFlow {
    Introduction,
    ChooseSeed,
    SeedDetails(WalletSetupRoute, Option<SeedChoiceError>),
    OpenWallet(WalletSetupChoice),
    BackupSeed(Mnemonic),
    Finish(Mnemonic, SeedOrigin),
}

pub async fn run<E>(
    settings: WalletSettings,
    remembered_wallet: Option<String>,
    replacement: crate::swap_drivers::WalletReplacementGuard,
    emitter: &E,
) -> Result<()>
where
    E: Emitter + Clone + 'static,
{
    let network = settings.network;
    let mut flow = initial_flow(network, remembered_wallet.as_deref()).await?;

    loop {
        flow = match flow {
            SetupFlow::Introduction => request_introduction(emitter).await?,
            SetupFlow::ChooseSeed => request_seed_route(network, emitter).await?,
            SetupFlow::SeedDetails(route, error) => {
                request_seed_details(network, emitter, route, error).await?
            }
            SetupFlow::OpenWallet(choice) => {
                seed_resolution_transition(seed_for(network, choice).await?)
            }
            SetupFlow::BackupSeed(mnemonic) => {
                let confirmed = request_seed_backup(network, emitter, &mnemonic).await?;
                backup_flow_transition(mnemonic, confirmed)
            }
            SetupFlow::Finish(mnemonic, origin) => {
                crate::seeds::remember(network, &mnemonic).await?;

                return crate::open_wallet::init(mnemonic, origin, settings, replacement, emitter)
                    .await;
            }
        };
    }
}

async fn initial_flow(network: Network, remembered_wallet: Option<&str>) -> Result<SetupFlow> {
    crate::backup::recover_interrupted_restore().await?;
    let wallets = crate::seeds::list(network).await?;

    Ok(initial_flow_transition(&wallets, remembered_wallet))
}

fn initial_flow_transition(
    wallets: &[RememberedSeed],
    remembered_wallet: Option<&str>,
) -> SetupFlow {
    if let Some(id) = remembered_wallet {
        if wallets.iter().any(|wallet| wallet.id == id) {
            return SetupFlow::OpenWallet(WalletSetupChoice::StoredSeed { id: id.to_owned() });
        }
        return SetupFlow::ChooseSeed;
    }
    if wallets.is_empty() {
        return SetupFlow::ChooseSeed;
    }

    SetupFlow::SeedDetails(WalletSetupRoute::Open, None)
}

enum SeedResolution {
    Generated(Mnemonic),
    Provided(Mnemonic),
    Nothing,
    Rejected(SeedChoiceError),
}

fn seed_resolution_transition(resolution: SeedResolution) -> SetupFlow {
    match resolution {
        SeedResolution::Generated(mnemonic) => SetupFlow::BackupSeed(mnemonic),
        SeedResolution::Provided(mnemonic) => SetupFlow::Finish(mnemonic, SeedOrigin::Provided),
        SeedResolution::Nothing => SetupFlow::ChooseSeed,
        SeedResolution::Rejected(error) => {
            tracing::warn!(target: "moksha_engine", ?error, "Could not use that seed, asking again");
            let route = match error {
                SeedChoiceError::InvalidSeedPhrase { .. } => WalletSetupRoute::Existing,
                SeedChoiceError::InvalidBackup { .. } => WalletSetupRoute::Backup,
            };
            SetupFlow::SeedDetails(route, Some(error))
        }
    }
}

fn backup_flow_transition(mnemonic: Mnemonic, confirmed: bool) -> SetupFlow {
    if confirmed {
        return SetupFlow::Finish(mnemonic, SeedOrigin::Generated);
    }

    tracing::info!(target: "moksha_engine", "Seed backup declined; starting over");
    SetupFlow::ChooseSeed
}

async fn seed_for(network: Network, choice: WalletSetupChoice) -> Result<SeedResolution> {
    match choice {
        WalletSetupChoice::Backup { archive } => {
            if let Err(error) = crate::backup::check_archive(&archive, network) {
                return Ok(SeedResolution::Rejected(SeedChoiceError::InvalidBackup {
                    message: format!("{error:#}"),
                }));
            }
            crate::backup::restore_before_wallet_open(&archive, network)
                .await
                .map(SeedResolution::Provided)
        }
        WalletSetupChoice::NewSeed => crate::seeds::generate().map(SeedResolution::Generated),
        WalletSetupChoice::ExistingSeed { seed } => {
            let mnemonic = if seed
                .iter()
                .any(|word| word.is_empty() || word.chars().any(char::is_whitespace))
            {
                Err(anyhow::anyhow!(
                    "Each seed entry must contain exactly one word"
                ))
            } else {
                Mnemonic::parse_in_normalized(Language::English, &seed.join(" "))
                    .map_err(seed_phrase_error)
            }
            .context("That is not a valid BIP39 seed phrase");

            match mnemonic {
                Ok(mnemonic) => Ok(SeedResolution::Provided(mnemonic)),
                Err(error) => Ok(SeedResolution::Rejected(
                    SeedChoiceError::InvalidSeedPhrase {
                        message: format!("{error:#}"),
                    },
                )),
            }
        }
        WalletSetupChoice::StoredSeed { id } => crate::seeds::open(network, &id)
            .await
            .map(SeedResolution::Provided),
        WalletSetupChoice::ForgetSeed { id } => {
            crate::seeds::forget(network, &id).await?;
            tracing::info!(target: "moksha_engine", %id, "Forgot a remembered wallet");
            Ok(SeedResolution::Nothing)
        }
    }
}

fn seed_phrase_error(error: bip39::Error) -> anyhow::Error {
    if let bip39::Error::UnknownWord(index) = error {
        return anyhow::anyhow!("Word {} is not in the BIP39 English word list", index + 1);
    }
    anyhow::Error::new(error)
}

async fn request_introduction(emitter: &impl Emitter) -> Result<SetupFlow> {
    introduction_transition(
        await_setup_response(emitter, WalletSetupStep::Introduction, None).await?,
    )
}

fn introduction_transition(response: WalletSetupResponse) -> Result<SetupFlow> {
    match response {
        WalletSetupResponse::Continue => Ok(SetupFlow::ChooseSeed),
        other => anyhow::bail!("Expected the introduction to continue, got {other:?}"),
    }
}

async fn request_seed_route(network: Network, emitter: &impl Emitter) -> Result<SetupFlow> {
    let wallets = remembered_wallets(network).await?;
    let step = WalletSetupStep::ChooseSeed { wallets };
    let response = await_setup_response(emitter, step, None).await?;

    seed_route_transition(response)
}

fn seed_route_transition(response: WalletSetupResponse) -> Result<SetupFlow> {
    match response {
        WalletSetupResponse::Back => Ok(SetupFlow::Introduction),
        WalletSetupResponse::Route(route) => Ok(SetupFlow::SeedDetails(route, None)),
        other => anyhow::bail!("Expected a seed route or back, got {other:?}"),
    }
}

async fn request_seed_details(
    network: Network,
    emitter: &impl Emitter,
    route: WalletSetupRoute,
    error: Option<SeedChoiceError>,
) -> Result<SetupFlow> {
    let wallets = remembered_wallets(network).await?;
    let step = WalletSetupStep::SeedDetails {
        route,
        error,
        wallets,
    };
    let response = await_setup_response(emitter, step, None).await?;

    seed_details_transition(route, response)
}

fn seed_details_transition(
    route: WalletSetupRoute,
    response: WalletSetupResponse,
) -> Result<SetupFlow> {
    match response {
        WalletSetupResponse::Back => Ok(SetupFlow::ChooseSeed),
        WalletSetupResponse::Restart if route == WalletSetupRoute::Open => {
            Ok(SetupFlow::Introduction)
        }
        WalletSetupResponse::Choice(choice) if choice_matches_route(route, &choice) => {
            Ok(SetupFlow::OpenWallet(choice))
        }
        WalletSetupResponse::Choice(choice) => {
            anyhow::bail!("Expected a {route:?} seed choice, got {choice:?}")
        }
        other => anyhow::bail!("Expected a seed choice or back, got {other:?}"),
    }
}

fn choice_matches_route(route: WalletSetupRoute, choice: &WalletSetupChoice) -> bool {
    matches!(
        (route, choice),
        (
            WalletSetupRoute::Open,
            WalletSetupChoice::StoredSeed { .. } | WalletSetupChoice::ForgetSeed { .. }
        ) | (WalletSetupRoute::New, WalletSetupChoice::NewSeed)
            | (WalletSetupRoute::Backup, WalletSetupChoice::Backup { .. })
            | (
                WalletSetupRoute::Existing,
                WalletSetupChoice::ExistingSeed { .. }
            )
    )
}

async fn remembered_wallets(network: Network) -> Result<Vec<RememberedWallet>> {
    let mut wallets = Vec::new();
    for RememberedSeed { id, created_at_ms } in crate::seeds::list(network).await? {
        let finished_swaps = match crate::storage::finished_swap_count(network, &id).await {
            Ok(count) => FinishedSwapCount::Counted(count),
            Err(error) => {
                let error = format!("{error:#}");
                tracing::warn!(
                    wallet = %id,
                    error = %error,
                    "Could not count the swaps of a wallet"
                );
                FinishedSwapCount::Unreadable(error)
            }
        };
        wallets.push(RememberedWallet {
            id,
            created_at_ms,
            finished_swaps,
        });
    }
    Ok(wallets)
}

async fn request_seed_backup(
    network: Network,
    emitter: &impl Emitter,
    mnemonic: &Mnemonic,
) -> Result<bool> {
    let step = WalletSetupStep::BackupSeed {
        first_wallet_setup: crate::seeds::list(network).await?.is_empty(),
    };

    backup_transition(await_setup_response(emitter, step, Some(mnemonic.clone())).await?)
}

fn backup_transition(response: WalletSetupResponse) -> Result<bool> {
    match response {
        WalletSetupResponse::BackupConfirmed(confirmed) => Ok(confirmed),
        other => anyhow::bail!("Expected a backup confirmation, got {other:?}"),
    }
}

#[cfg(test)]
mod tests;
