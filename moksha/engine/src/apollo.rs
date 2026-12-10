use crate::tracing_bridge::swap_span;
use anyhow::{bail, Context, Result};
use bitcoin_wallet::BitcoinWallet;
use futures::channel::mpsc;
use futures::future::{AbortHandle, Abortable};
use futures::{FutureExt, StreamExt};
use moksha_protocol::{Emitter, EngineEvent};
use moksha_swap_db::AutomergeDatabase;
use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::future::Future;
use std::rc::Rc;
use std::sync::Arc;
use std::time::Duration;
use swap_bob::apollo::{
    is_decode_error, publish_pass, recover_after_sync, reserve_pending_apollo_outpoints, retry_db,
    ApolloManager, ApolloStatus, ApolloSwapState, ApolloSwapStatus, Pass, PassEvent,
    APOLLO_RECOVERY_INTERVAL, TX_APOLLO_MIN_CONFIRMATIONS,
};
use swap_machine::common::Database;
use swap_p2p::timer;
use tracing::Instrument;
use uuid::Uuid;

const POLL_INTERVAL: Duration = Duration::from_secs(60);
const MAX_CONCURRENT_PUBLISHERS: usize = 16;
const RETRY_INTERVAL: Duration = Duration::from_secs(30);

struct Registry {
    generation: u64,
    states: BTreeMap<Uuid, ApolloSwapState>,
    running: HashSet<Uuid>,
    wake: Option<mpsc::UnboundedSender<()>>,
    aborts: HashMap<u64, AbortHandle>,
    next_task: u64,
}

thread_local! {
    static REGISTRY: RefCell<Registry> = RefCell::new(Registry {
        generation: 0,
        states: BTreeMap::new(),
        running: HashSet::new(),
        wake: None,
        aborts: HashMap::new(),
        next_task: 0,
    });
}

struct Handle;

impl ApolloManager for Handle {
    fn wake(&self) {
        wake();
    }
}

pub(crate) fn wake() {
    REGISTRY.with(|registry| {
        if let Some(sender) = &registry.borrow().wake {
            let _ = sender.unbounded_send(());
        }
    });
}

pub(crate) fn handle() -> Arc<dyn ApolloManager> {
    Arc::new(Handle)
}

pub(crate) fn status() -> ApolloStatus {
    REGISTRY.with(|registry| ApolloStatus {
        swaps: registry
            .borrow()
            .states
            .iter()
            .map(|(swap_id, state)| ApolloSwapStatus {
                swap_id: *swap_id,
                state: *state,
            })
            .collect(),
    })
}

fn generation() -> u64 {
    REGISTRY.with(|registry| registry.borrow().generation)
}

fn set_state(generation: u64, swap_id: Uuid, state: ApolloSwapState, emitter: &impl Emitter) {
    let changed = REGISTRY.with(|registry| {
        let mut registry = registry.borrow_mut();
        if registry.generation != generation {
            return false;
        }
        registry.states.insert(swap_id, state) != Some(state)
    });
    if changed {
        emitter.emit(EngineEvent::ApolloStatus(status()));
    }
}

pub(crate) fn stop() {
    let aborts = REGISTRY.with(|registry| {
        let mut registry = registry.borrow_mut();
        registry.generation += 1;
        registry.states.clear();
        registry.running.clear();
        registry.wake = None;
        std::mem::take(&mut registry.aborts)
    });
    for abort in aborts.into_values() {
        abort.abort();
    }
    moksha_bitcoin_wallet::clear_reserved();
}

fn spawn(task: impl Future<Output = ()> + 'static) {
    let (handle, registration) = AbortHandle::new_pair();
    let (generation, id) = REGISTRY.with(|registry| {
        let mut registry = registry.borrow_mut();
        let id = registry.next_task;
        registry.next_task += 1;
        registry.aborts.insert(id, handle);
        (registry.generation, id)
    });
    wasm_bindgen_futures::spawn_local(async move {
        let _ = Abortable::new(task, registration).await;
        REGISTRY.with(|registry| {
            let mut registry = registry.borrow_mut();
            if registry.generation == generation {
                registry.aborts.remove(&id);
            }
        });
    });
}

pub(crate) async fn start_publisher<E>(
    wallet: Arc<dyn BitcoinWallet>,
    db: Arc<AutomergeDatabase>,
    emitter: E,
) -> Result<()>
where
    E: Emitter + Clone + 'static,
{
    let (sender, receiver) = mpsc::unbounded();
    let generation = REGISTRY.with(|registry| {
        let mut registry = registry.borrow_mut();
        registry.wake = Some(sender);
        registry.generation
    });

    let invalid = reserve_pending_apollo_outpoints(db.as_ref(), |outpoints| {
        wallet.reserve_outpoints(outpoints)
    })
    .await
    .context("Failed to reserve the outputs of the pending Apollo transactions")?;
    if !invalid.is_empty() {
        bail!(
            "The on-chain backup rows of {} swap(s) cannot be read: {}",
            invalid.len(),
            invalid.join("; ")
        );
    }

    let reconciler = Reconciler {
        generation,
        wallet,
        db,
        emitter,
    };
    spawn(reconciler.run(receiver));

    Ok(())
}

pub(crate) fn start_recovery<E>(
    wallet: Arc<dyn BitcoinWallet>,
    db: Arc<AutomergeDatabase>,
    emitter: E,
) where
    E: Emitter + Clone + 'static,
{
    let generation = generation();
    spawn(recovery_loop(generation, wallet, db, emitter));
}

struct Reconciler<E> {
    generation: u64,
    wallet: Arc<dyn BitcoinWallet>,
    db: Arc<AutomergeDatabase>,
    emitter: E,
}

impl<E: Emitter + Clone + 'static> Reconciler<E> {
    async fn run(self, mut wake: mpsc::UnboundedReceiver<()>) {
        loop {
            if generation() != self.generation {
                return;
            }
            self.reconcile().await;

            let sleep = timer::sleep(POLL_INTERVAL).fuse();
            futures::pin_mut!(sleep);
            futures::select_biased! {
                _ = wake.next() => {}
                () = sleep => {}
            }
        }
    }

    async fn reconcile(&self) {
        let pending = match self.db.pending_apollo_progress().await {
            Ok(pending) => pending,
            Err(error) => {
                tracing::error!(target: "moksha_engine", ?error, "Failed to load the pending Apollo progress");
                return;
            }
        };
        for (swap_id, error) in pending.corrupt {
            tracing::error!(target: "moksha_engine", %swap_id, ?error, "Apollo progress row is corrupt, it is skipped");
        }
        self.wallet.reserve_outpoints(
            pending
                .ready
                .iter()
                .flat_map(|(_, progress)| progress.tx().input.iter())
                .map(|input| input.previous_output)
                .collect(),
        );

        let pending_ids: HashSet<Uuid> = pending.ready.iter().map(|(id, _)| *id).collect();
        let mut to_start = Vec::new();
        let changed = REGISTRY.with(|registry| {
            let mut registry = registry.borrow_mut();
            if registry.generation != self.generation {
                return false;
            }
            let before = registry.states.clone();
            registry.states.retain(|id, state| {
                pending_ids.contains(id)
                    || matches!(
                        state,
                        ApolloSwapState::Confirmed | ApolloSwapState::Abandoned
                    )
            });
            for (swap_id, progress) in &pending.ready {
                if registry.running.contains(swap_id) {
                    continue;
                }
                if registry.running.len() >= MAX_CONCURRENT_PUBLISHERS {
                    registry
                        .states
                        .entry(*swap_id)
                        .or_insert(ApolloSwapState::Waiting);
                    continue;
                }
                registry.running.insert(*swap_id);
                let state = match progress {
                    swap_machine::bob::ApolloProgress::Published(_) => ApolloSwapState::Published,
                    _ => ApolloSwapState::Publishing,
                };
                registry.states.insert(*swap_id, state);
                to_start.push(*swap_id);
            }
            registry.states != before
        });
        for swap_id in to_start {
            spawn(
                publisher(
                    self.generation,
                    swap_id,
                    self.wallet.clone(),
                    self.db.clone(),
                    self.emitter.clone(),
                )
                .instrument(swap_span(swap_id)),
            );
        }
        if changed {
            self.emitter.emit(EngineEvent::ApolloStatus(status()));
        }
    }
}

async fn publisher<E: Emitter>(
    generation: u64,
    swap_id: Uuid,
    wallet: Arc<dyn BitcoinWallet>,
    db: Arc<AutomergeDatabase>,
    emitter: E,
) {
    let required_confirmations = TX_APOLLO_MIN_CONFIRMATIONS.max(wallet.finality_confirmations());
    let rebroadcast_interval = match crate::swap::env_config() {
        Ok(config) => config.bitcoin_apollo_rebroadcast_interval,
        Err(error) => {
            tracing::warn!(target: "moksha_engine", %swap_id, ?error, "No swap environment for the Apollo publisher");
            RETRY_INTERVAL
        }
    };

    loop {
        if generation != self::generation() {
            return;
        }
        let progress = match retry_db("Loading the Apollo progress", || {
            db.get_apollo_progress(swap_id)
        })
        .await
        .and_then(|progress| progress.context("Swap has no Apollo progress"))
        {
            Ok(progress) => progress,
            Err(error) => {
                tracing::error!(target: "moksha_engine", %swap_id, ?error, "Apollo progress cannot be read, the swap is skipped");
                set_state(generation, swap_id, ApolloSwapState::Retrying, &emitter);
                break;
            }
        };
        if progress.is_complete() {
            let state = match progress {
                swap_machine::bob::ApolloProgress::Confirmed(_) => ApolloSwapState::Confirmed,
                _ => ApolloSwapState::Abandoned,
            };
            set_state(generation, swap_id, state, &emitter);
            break;
        }

        match publish_pass(
            wallet.as_ref(),
            db.as_ref(),
            swap_id,
            &progress,
            required_confirmations,
        )
        .await
        {
            Ok((pass, event)) => {
                let state = match event {
                    PassEvent::Published => ApolloSwapState::Published,
                    PassEvent::Confirmed => ApolloSwapState::Confirmed,
                    PassEvent::Abandoned | PassEvent::Failed => ApolloSwapState::Abandoned,
                    PassEvent::Transient => ApolloSwapState::Retrying,
                };
                set_state(generation, swap_id, state, &emitter);
                match pass {
                    Pass::Done => break,
                    Pass::Advanced => continue,
                    Pass::Wait => {}
                }
            }
            Err(error) => {
                tracing::warn!(target: "moksha_engine", %swap_id, ?error, "Failed to advance Apollo, will retry");
                set_state(generation, swap_id, ApolloSwapState::Retrying, &emitter);
                if is_decode_error(&error) {
                    break;
                }
            }
        }
        timer::sleep(rebroadcast_interval).await;
    }

    let stale = REGISTRY.with(|registry| {
        let mut registry = registry.borrow_mut();
        if registry.generation != generation {
            return true;
        }
        registry.running.remove(&swap_id);
        false
    });
    if !stale {
        wake();
    }
}

async fn recovery_loop<E: Emitter + Clone + 'static>(
    generation: u64,
    wallet: Arc<dyn BitcoinWallet>,
    db: Arc<AutomergeDatabase>,
    emitter: E,
) {
    let keys = match crate::open_wallet::apollo_keys() {
        Ok(keys) => keys,
        Err(error) => {
            tracing::warn!(target: "moksha_engine", ?error, "No Apollo keys, skipping recovery");
            return;
        }
    };

    loop {
        if generation != self::generation() {
            return;
        }
        let recovered = Rc::new(RefCell::new(Vec::new()));
        let on_recovered = |swap_id| {
            recovered.borrow_mut().push(swap_id);
            emitter.emit(EngineEvent::ApolloRecovered {
                swap_ids: vec![swap_id],
            });
            wake();
        };
        let run = recover_after_sync(wallet.as_ref(), &keys, db.as_ref(), on_recovered).fuse();
        let deadline = timer::sleep(APOLLO_RECOVERY_INTERVAL).fuse();
        futures::pin_mut!(run, deadline);
        futures::select_biased! {
            () = run => {}
            () = deadline => {
                tracing::warn!(target: "moksha_engine", "Apollo recovery is still retrying some candidates, starting a new scan");
            }
        }
        if generation != self::generation() {
            return;
        }
        let recovered = recovered.borrow().clone();
        if !recovered.is_empty() {
            tracing::info!(target: "moksha_engine", ?recovered, "Recovered swaps from Apollo transactions");
        }
        timer::sleep(APOLLO_RECOVERY_INTERVAL).await;
    }
}
