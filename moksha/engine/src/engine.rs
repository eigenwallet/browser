use crate::open_wallet::WalletSettings;
use crate::swap::StartSwapRequest;
use crate::swap_drivers::{SwapDriverHandle, SwapDrivers};
use crate::tracing_bridge::swap_span;
use crate::wallet_operations::{WalletOperationHandle, WalletOperations};
use crate::withdrawals::{WithdrawalHandle, Withdrawals};
use anyhow::{bail, Context, Result};
use futures::channel::mpsc;
use futures::StreamExt;
use moksha_protocol::{
    BitcoinLockAmountEstimate, BitcoinNetwork, Command, CommandFailure, CommandRequest, Emitter,
    EngineEvent, SeedPhrase, WalletBackupExport, WalletOperationKind,
};
use monero_address::MoneroAddress;
use std::cell::RefCell;
use std::collections::HashSet;
use std::fmt;
use std::future::Future;
use swap_bob::{EventLoopEmitter, SwapProgressEmitter};
use tracing::{Instrument, Span};
use uuid::Uuid;

const QUEUE_DEPTH: usize = 32;

const CONCURRENT_COMMANDS: usize = 32;

#[cfg(feature = "regtest")]
const REGTEST_PANIC_ADDRESS: &str = "moksha-e2e-panic";

thread_local! {
    static COMMANDS: RefCell<Option<mpsc::Sender<CommandRequest>>> = const { RefCell::new(None) };
    static SWAP_DRIVERS: RefCell<Option<SwapDrivers>> = const { RefCell::new(None) };
    static WALLET_OPERATIONS: RefCell<Option<WalletOperations>> = const { RefCell::new(None) };
    static WITHDRAWALS: RefCell<Option<Withdrawals>> = const { RefCell::new(None) };
}

pub fn start<E: Emitter + EventLoopEmitter + SwapProgressEmitter + Clone + 'static>(emitter: E) {
    let (sender, receiver) = mpsc::channel(QUEUE_DEPTH);
    COMMANDS.with(|slot| slot.borrow_mut().replace(sender));

    let swap_drivers = crate::swap_drivers::start(emitter.clone());
    let swap_driver_handle = swap_drivers.handle();
    SWAP_DRIVERS.with(|slot| slot.borrow_mut().replace(swap_drivers));

    let wallet_operations = crate::wallet_operations::start(emitter.clone());
    let wallet_operation_handle = wallet_operations.handle();
    WALLET_OPERATIONS.with(|slot| slot.borrow_mut().replace(wallet_operations));

    let withdrawals = crate::withdrawals::start();
    let withdrawal_handle = withdrawals.handle();
    WITHDRAWALS.with(|slot| slot.borrow_mut().replace(withdrawals));

    wasm_bindgen_futures::spawn_local(run(
        receiver,
        emitter,
        swap_driver_handle,
        wallet_operation_handle,
        withdrawal_handle,
    ));
}

#[cfg(test)]
pub(crate) fn swap_driver_handle() -> Result<SwapDriverHandle> {
    SWAP_DRIVERS.with(|slot| {
        slot.borrow()
            .as_ref()
            .context("The swap-driver actor has not been started")
            .map(SwapDrivers::handle)
    })
}

#[derive(Debug)]
pub struct Busy;

impl fmt::Display for Busy {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "The engine is busy; try again in a moment")
    }
}

impl std::error::Error for Busy {}

pub fn submit(request: CommandRequest) -> Result<()> {
    Uuid::parse_str(&request.request_id)
        .with_context(|| format!("{} is not a command request id", request.request_id))?;
    COMMANDS.with(|slot| {
        let mut slot = slot.borrow_mut();
        let sender = slot.as_mut().context("The engine has not been started")?;

        let Err(error) = sender.try_send(request) else {
            return Ok(());
        };

        match error.is_full() {
            true => Err(Busy.into()),
            false => bail!("The engine has stopped"),
        }
    })
}

async fn run<E: Emitter + EventLoopEmitter + SwapProgressEmitter + Clone + 'static>(
    commands: mpsc::Receiver<CommandRequest>,
    emitter: E,
    swap_drivers: SwapDriverHandle,
    wallet_operations: WalletOperationHandle,
    withdrawals: WithdrawalHandle,
) {
    commands
        .for_each_concurrent(CONCURRENT_COMMANDS, |request| {
            let span = command_span(&request.command);
            execute(
                request,
                emitter.clone(),
                swap_drivers.clone(),
                wallet_operations.clone(),
                withdrawals.clone(),
            )
            .instrument(span)
        })
        .await;
}

fn command_span(command: &Command) -> Span {
    let Some(swap_id) = command.swap_id() else {
        return Span::none();
    };
    match Uuid::parse_str(swap_id) {
        Ok(swap_id) => swap_span(swap_id),
        Err(_) => Span::none(),
    }
}

async fn execute<E: Emitter + EventLoopEmitter + SwapProgressEmitter + Clone + 'static>(
    request: CommandRequest,
    emitter: E,
    swap_drivers: SwapDriverHandle,
    wallet_operations: WalletOperationHandle,
    withdrawals: WithdrawalHandle,
) {
    let request_id = request.request_id;
    let command = request.command;
    let name = command.name();

    let outcome = match command {
        Command::SetupWallet {
            esplora_urls,
            sync_servers,
            network,
            monero_double_spend_safe_confirmations,
            enable_apollo,
            remembered_wallet,
        } => {
            async {
                let replacement = swap_drivers
                    .begin_wallet_replacement()
                    .await
                    .context("Failed to reserve the wallet replacement")?;
                let operation_emitter = emitter.clone();
                wallet_operations
                    .start(WalletOperationKind::Setup, move || async move {
                        crate::setup::run(
                            WalletSettings {
                                esplora_urls,
                                sync_servers,
                                network: bitcoin_network(network),
                                monero_double_spend_safe_confirmations,
                                enable_apollo,
                            },
                            remembered_wallet,
                            replacement,
                            &operation_emitter,
                        )
                        .await
                    })
                    .await
                    .context("Failed to start wallet setup")
            }
            .await
        }
        Command::SyncWallet => {
            let operation_emitter = emitter.clone();
            wallet_operations
                .start(WalletOperationKind::Sync, move || async move {
                    crate::open_wallet::open()?
                        .scan(false, &operation_emitter)
                        .await
                })
                .await
                .context("Failed to start the wallet sync")
        }
        Command::FullScanWallet => {
            let operation_emitter = emitter.clone();
            wallet_operations
                .start(WalletOperationKind::Sync, move || async move {
                    crate::open_wallet::open()?
                        .scan(true, &operation_emitter)
                        .await
                })
                .await
                .context("Failed to start the full wallet scan")
        }
        Command::ValidateMoneroAddress { address, network } => {
            #[cfg(feature = "regtest")]
            if address == REGTEST_PANIC_ADDRESS {
                panic!("moksha-e2e stopped the engine on purpose");
            }
            let network = match network {
                BitcoinNetwork::Mainnet => monero_address::Network::Mainnet,
                BitcoinNetwork::Testnet if cfg!(feature = "regtest") => {
                    monero_address::Network::Mainnet
                }
                BitcoinNetwork::Testnet => monero_address::Network::Stagenet,
            };
            MoneroAddress::from_str(network, address.trim())
                .map(|_| ())
                .context("Invalid Monero address")
        }
        Command::ValidateBitcoinAddress { address, network } => {
            let network = bitcoin_network(network);
            crate::swap::parse_bitcoin_address(network, &address)
                .map(|_| ())
                .context("Invalid Bitcoin address")
        }
        Command::EstimateBitcoinLock {
            query_id,
            purpose,
            input,
        } => async {
            let bitcoin = crate::open_wallet::bitcoin()?;
            let enable_apollo = crate::open_wallet::apollo_enabled()?;
            moksha_bitcoin_wallet::estimate_lock_amount(&bitcoin, enable_apollo, input).await
        }
        .await
        .map(|estimate| {
            emitter.emit(EngineEvent::BitcoinLockAmountEstimate(
                BitcoinLockAmountEstimate {
                    query_id,
                    purpose,
                    entered_sats: estimate.entered.to_sat(),
                    lock_sats: estimate.lock.to_sat(),
                    fee_sats: estimate.fee.to_sat(),
                    apollo_fee_sats: estimate.apollo_fee.map(|fee| fee.to_sat()),
                },
            ));
        })
        .context("Failed to estimate the Bitcoin lock amount"),
        Command::SubscribeMaker { maker, quote_url } => {
            crate::swap::subscribe_maker(&maker, quote_url.as_deref(), &emitter).await
        }
        Command::SolveCaptcha { maker } => crate::swap::solve_captcha(&maker, &emitter).await,
        Command::StartSwap {
            maker,
            monero_nodes,
            btc_sats,
            monero_receive_address,
            bitcoin_refund_address,
            website_origin,
        } => {
            let driver_emitter = emitter.clone();
            let driver_handle = swap_drivers.clone();
            swap_drivers
                .start(move |identity, cancellation| async move {
                    crate::swap::start_flow(
                        identity.swap_id,
                        identity.flow_id,
                        cancellation,
                        driver_handle,
                        StartSwapRequest {
                            maker_addrs: maker,
                            btc_sats,
                            monero_nodes,
                            monero_receive_address,
                            bitcoin_refund_address,
                            website_origin,
                        },
                        &driver_emitter,
                    )
                    .await
                })
                .await
                .map(|_| ())
        }
        Command::ListResumableSwaps => crate::storage::swap_database()
            .and_then(|database| Ok(database.resumable_swaps()?))
            .map(|swaps| {
                emitter.emit(EngineEvent::ResumableSwaps(swaps));
            }),
        Command::ListPastSwaps { limit, offset } => crate::storage::swap_database()
            .context("Failed to open the swap database for history")
            .and_then(|database| Ok(database.past_swaps(limit, offset)?))
            .map(|page| emitter.emit(EngineEvent::PastSwaps(page))),
        Command::ListWalletTransactions => crate::open_wallet::transactions()
            .map(|transactions| emitter.emit(EngineEvent::WalletTransactions(transactions))),
        Command::ResumeSwap {
            swap_id,
            monero_nodes,
        } => {
            async {
                let parsed = Uuid::parse_str(&swap_id)
                    .with_context(|| format!("{swap_id} is not a swap id"))?;
                resume_explicitly(
                    parsed,
                    resume_swap_driver(
                        &swap_drivers,
                        parsed,
                        monero_nodes,
                        emitter.clone(),
                        ResumeSource::Manual,
                    ),
                    set_auto_resume,
                )
                .await
            }
            .await
        }
        Command::WakeRetry { swap_id, retry_id } => {
            async {
                let swap_id = Uuid::parse_str(&swap_id).context("Invalid swap ID")?;
                let retry_id = Uuid::parse_str(&retry_id).context("Invalid retry ID")?;
                resume_explicitly(
                    swap_id,
                    swap_drivers.wake_retry(swap_id, retry_id),
                    set_auto_resume,
                )
                .await
            }
            .await
        }
        Command::ResumeAllSwaps { monero_nodes } => {
            async {
                let live = swap_drivers
                    .snapshot()
                    .await
                    .context("Failed to read running swaps before startup resume")?
                    .into_iter()
                    .map(|driver| driver.swap_id)
                    .collect::<HashSet<_>>();
                let swap_ids = async {
                    let database = crate::storage::swap_database()?;
                    Ok::<_, anyhow::Error>(database.auto_resumable_swap_ids().await?)
                }
                .await
                .context("Failed to read auto-resume preferences")?;
                resume_each(swap_ids, live, |swap_id| {
                    resume_swap_driver(
                        &swap_drivers,
                        swap_id,
                        monero_nodes.clone(),
                        emitter.clone(),
                        ResumeSource::Startup(swap_drivers.pending_opt_outs.clone()),
                    )
                })
                .await
            }
            .await
        }
        Command::ListSwapDrivers => swap_drivers.announce().await,
        Command::ResolveApproval { request_id, accept } => {
            crate::channel::pending::resolve_approval(&request_id, accept)
        }
        Command::ResolveSetup {
            request_id,
            response,
        } => crate::channel::pending::resolve_setup(&request_id, response),
        Command::ResolveCaptcha { request_id, token } => {
            moksha_p2p::captcha::resolve_captcha(&request_id, token)
        }
        Command::ResolveSwapStart {
            request_id,
            response,
        } => crate::channel::pending::resolve_swap_start(&request_id, response),
        Command::WithdrawBitcoin {
            flow_id,
            address,
            amount_sats,
        } => {
            crate::withdraw::start(
                &withdrawals,
                &flow_id,
                &address,
                amount_sats,
                emitter.clone(),
            )
            .await
        }
        Command::ResolveWithdraw { request_id, accept } => {
            crate::channel::pending::resolve_withdraw(&request_id, accept)
        }
        Command::CancelSwap {
            swap_id,
            run_id,
            disable_auto_resume,
            setup,
        } => {
            cancel_swap(
                &swap_drivers,
                &swap_id,
                run_id.as_deref(),
                disable_auto_resume,
                setup,
                set_auto_resume,
            )
            .await
        }
        Command::MemoryUsage => {
            emitter.emit(EngineEvent::MemoryUsage(crate::channel::memory_usage()));
            Ok(())
        }
        Command::SyncSummary => crate::open_wallet::sync_summary().await.map(|summary| {
            emitter.emit(EngineEvent::SyncSummary(summary));
        }),
        Command::GetSeedPhrase {
            query_id,
            fingerprint,
        } => crate::open_wallet::seed_phrase(&fingerprint)
            .await
            .map(|seed| emitter.emit(EngineEvent::SeedPhrase(SeedPhrase { query_id, seed })))
            .context("Failed to read the open wallet's seed phrase"),
        Command::GetSetupSeed {
            query_id,
            request_id,
        } => crate::channel::pending::setup_seed(&request_id)
            .map(|seed| emitter.emit(EngineEvent::SeedPhrase(SeedPhrase { query_id, seed })))
            .context("Failed to read the seed of the wallet setup"),
        Command::ExportWalletBackup {
            query_id,
            network,
            fingerprint,
        } => {
            async {
                let network = bitcoin_network(network);
                let (filename, archive) = crate::backup::export_zip(network, &fingerprint).await?;
                emitter.emit(EngineEvent::WalletBackup(WalletBackupExport {
                    query_id,
                    filename,
                    archive,
                }));
                Ok(())
            }
            .await
        }
        Command::ApolloStatus => {
            emitter.emit(EngineEvent::ApolloStatus(crate::apollo::status()));
            Ok(())
        }
        Command::StorageDiagnostics => crate::storage_diagnostics::collect()
            .await
            .map(|diagnostics| emitter.emit(EngineEvent::StorageDiagnostics(diagnostics)))
            .context("Failed to read the storage diagnostics"),
    };

    let error = outcome.err().map(|error| command_failure(&error));

    if let Some(error) = &error {
        tracing::error!(target: "moksha_engine", kind = ?error.kind, command = %name, "Command failed");
    }

    emitter.emit(EngineEvent::CommandDone {
        request_id,
        command: name,
        error,
    });
}

async fn resume_each<F, Fut>(
    swap_ids: Vec<Uuid>,
    live: HashSet<String>,
    mut resume: F,
) -> Result<()>
where
    F: FnMut(Uuid) -> Fut,
    Fut: Future<Output = Result<()>>,
{
    let mut failures = Vec::new();
    for swap_id in swap_ids {
        if live.contains(&swap_id.to_string()) {
            continue;
        }
        if let Err(error) = resume(swap_id).await {
            if error.is::<StartupDisabled>() {
                continue;
            }
            failures.push(format!(
                "{swap_id}: {}",
                crate::channel::error_chain(&error)
            ));
        }
    }

    anyhow::ensure!(
        failures.is_empty(),
        "Failed to auto-resume {} swap(s): {}",
        failures.len(),
        failures.join("; ")
    );
    Ok(())
}

async fn set_auto_resume(swap_id: Uuid, auto_resume: bool) -> Result<()> {
    crate::storage::swap_database()?
        .set_auto_resume(swap_id, auto_resume)
        .await?;
    Ok(())
}

async fn cancel_swap<F, Fut>(
    swap_drivers: &SwapDriverHandle,
    swap_id: &str,
    run_id: Option<&str>,
    disable_auto_resume: bool,
    setup: bool,
    set_auto_resume: F,
) -> Result<()>
where
    F: FnOnce(Uuid, bool) -> Fut,
    Fut: Future<Output = Result<()>>,
{
    let swap_id =
        Uuid::parse_str(swap_id).with_context(|| format!("{swap_id} is not a swap id"))?;
    let run_id = run_id
        .map(Uuid::parse_str)
        .transpose()
        .context("Invalid swap driver registration")?;
    let _pending = disable_auto_resume.then(|| swap_drivers.pending_opt_outs.begin(swap_id));
    let stopped = swap_drivers
        .cancel(swap_id, run_id, setup)
        .await
        .with_context(|| format!("Cannot cancel swap {swap_id}"));

    if !disable_auto_resume
        || stopped
            .as_ref()
            .is_err_and(|error| setup || error.is::<crate::swap_drivers::StaleDriver>())
    {
        return stopped;
    }

    let recorded = set_auto_resume(swap_id, false)
        .await
        .with_context(|| format!("Failed to disable auto-resume for swap {swap_id}"));

    let Err(stopped) = stopped else {
        return recorded;
    };
    let Err(recorded) = recorded else {
        return Err(stopped);
    };

    Err(anyhow::anyhow!(
        "{}; {}",
        crate::channel::error_chain(&stopped),
        crate::channel::error_chain(&recorded)
    ))
}

async fn resume_explicitly<F, Fut>(
    swap_id: Uuid,
    resume: impl Future<Output = Result<()>>,
    set_auto_resume: F,
) -> Result<()>
where
    F: FnOnce(Uuid, bool) -> Fut,
    Fut: Future<Output = Result<()>>,
{
    resume.await?;
    set_auto_resume(swap_id, true)
        .await
        .context("Resume was accepted, but the wallet could not enable auto-resume on startup")
}

enum ResumeSource {
    Manual,
    Startup(crate::swap_drivers::PendingOptOuts),
}

#[derive(Debug, thiserror::Error)]
#[error("The user disabled startup resume for this swap")]
struct StartupDisabled;

impl ResumeSource {
    fn check_preference(
        self,
        document: &moksha_store::document::Document,
        swap_id: Uuid,
    ) -> Result<()> {
        let Self::Startup(pending) = self else {
            return Ok(());
        };
        anyhow::ensure!(!pending.contains(swap_id), "Suspend is still in progress");
        if !moksha_swap_db::auto_resume_enabled(document, swap_id)? {
            bail!(StartupDisabled);
        }
        Ok(())
    }
}

async fn resume_swap_driver<E>(
    swap_drivers: &SwapDriverHandle,
    swap_id: Uuid,
    monero_nodes: Vec<String>,
    emitter: E,
    source: ResumeSource,
) -> Result<()>
where
    E: Emitter + EventLoopEmitter + SwapProgressEmitter + Clone + 'static,
{
    swap_drivers
        .try_resume(swap_id, move |swap_id, cancellation| {
            let document = crate::storage::active_wallet()?;
            source.check_preference(&document, swap_id)?;
            anyhow::ensure!(
                moksha_swap_db::is_resumable(&document, swap_id)?,
                "This swap can no longer be resumed."
            );
            Ok(async move {
                crate::swap::resume(
                    swap_id,
                    cancellation,
                    &monero_nodes,
                    Default::default(),
                    &emitter,
                )
                .await
            })
        })
        .await
        .map(|_| ())
}

fn bitcoin_network(network: BitcoinNetwork) -> bitcoin::Network {
    match network {
        BitcoinNetwork::Mainnet => bitcoin::Network::Bitcoin,
        BitcoinNetwork::Testnet if cfg!(feature = "regtest") => bitcoin::Network::Regtest,
        BitcoinNetwork::Testnet => bitcoin::Network::Testnet,
    }
}

fn command_failure(error: &anyhow::Error) -> CommandFailure {
    CommandFailure {
        message: crate::channel::error_chain(error),
        kind: crate::setup_error::stop_reason(error),
    }
}

#[cfg(test)]
mod tests;
