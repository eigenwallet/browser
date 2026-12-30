use super::{
    DriverCancellation, DriverExit, DriverFuture, DriverIdentity, DriverKind, DriverRetryControl,
    Message, RegistryError, ResumeFactory, StartFactory, StartIdentity, SwapDriverHandle,
    SwapDrivers, WalletReplacementGuard,
};
use crate::channel::emit_swap_start_step;
use crate::tracing_bridge::swap_span;
use anyhow::{bail, Context, Result};
use futures::{
    channel::{mpsc, oneshot},
    future::LocalBoxFuture,
    stream::FuturesUnordered,
    FutureExt, StreamExt,
};
use moksha_protocol::{
    Emitter, EngineEvent, SwapDriverPhase, SwapDriverSnapshot, SwapDriverTransitionKind,
    SwapStartStep,
};
use std::{
    collections::HashMap,
    rc::{Rc, Weak},
};
use tracing::Instrument;
use uuid::Uuid;

enum NewDriver {
    Start {
        identity: StartIdentity,
        factory: StartFactory,
    },
    Resume {
        swap_id: Uuid,
        factory: ResumeFactory,
    },
}

impl NewDriver {
    fn identity(&self) -> DriverIdentity {
        match self {
            Self::Start { identity, .. } => (*identity).into(),
            Self::Resume { swap_id, .. } => DriverIdentity {
                swap_id: *swap_id,
                kind: DriverKind::Resume,
                run_id: Uuid::new_v4(),
            },
        }
    }

    fn build(self, cancellation: DriverCancellation) -> Result<DriverFuture> {
        match self {
            Self::Start { identity, factory } => Ok(factory(identity, cancellation)),
            Self::Resume { swap_id, factory } => factory(swap_id, cancellation),
        }
    }
}

struct SwapDriverActor<E> {
    emitter: E,
    sender: Weak<mpsc::UnboundedSender<Message>>,
    entries: HashMap<Uuid, DriverEntry>,
    active_initiation: Option<Uuid>,
    wallet_replacement: bool,
}

struct DriverEntry {
    identity: DriverIdentity,
    state: EntryState,
    retry_wake: mpsc::UnboundedSender<()>,
}

enum EntryState {
    Live {
        cancel: oneshot::Sender<()>,
        phase: LivePhase,
    },
    Stopping,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum LivePhase {
    Initiating,
    Running,
    WaitingRetry(Uuid),
    WakingFromRetry,
}

impl EntryState {
    fn wire(&self) -> SwapDriverPhase {
        match self {
            Self::Live { phase, .. } => match phase {
                LivePhase::Initiating => SwapDriverPhase::Initiating,
                LivePhase::Running => SwapDriverPhase::Running,
                LivePhase::WaitingRetry(_) | LivePhase::WakingFromRetry => {
                    SwapDriverPhase::WaitingRetry
                }
            },
            Self::Stopping => SwapDriverPhase::Stopping,
        }
    }
}

struct DriverCompletion {
    swap_id: Uuid,
    outcome: Result<DriverExit>,
}

enum ActorEvent {
    Message(Option<Message>),
    Completion(DriverCompletion),
}

pub(super) fn build<E>(emitter: E) -> (SwapDrivers, LocalBoxFuture<'static, Result<()>>)
where
    E: Emitter + 'static,
{
    let (sender, receiver) = mpsc::unbounded();
    let sender = Rc::new(sender);
    let (shutdown, stopped) = oneshot::channel();
    let actor = SwapDriverActor {
        emitter,
        sender: Rc::downgrade(&sender),
        entries: HashMap::new(),
        active_initiation: None,
        wallet_replacement: false,
    };
    let drivers = SwapDrivers {
        handle: SwapDriverHandle {
            sender,
            pending_opt_outs: Default::default(),
        },
        shutdown,
    };

    (drivers, actor.run(receiver, stopped).boxed_local())
}

impl<E> SwapDriverActor<E>
where
    E: Emitter,
{
    async fn run(
        mut self,
        mut messages: mpsc::UnboundedReceiver<Message>,
        shutdown: oneshot::Receiver<()>,
    ) -> Result<()> {
        let mut drivers = FuturesUnordered::new();
        let shutdown = shutdown.fuse();
        futures::pin_mut!(shutdown);

        loop {
            let event = if drivers.is_empty() {
                futures::select_biased! {
                    _ = shutdown => return Ok(()),
                    message = messages.next().fuse() => ActorEvent::Message(message),
                }
            } else {
                futures::select_biased! {
                    _ = shutdown => return Ok(()),
                    message = messages.next().fuse() => ActorEvent::Message(message),
                    completion = drivers.next().fuse() => {
                        ActorEvent::Completion(
                            completion.context("The live driver set ended without a completion")?
                        )
                    }
                }
            };

            match event {
                ActorEvent::Message(Some(message)) => {
                    self.handle_message(message, &mut drivers)?;
                }
                ActorEvent::Message(None) => return Ok(()),
                ActorEvent::Completion(completion) => self.handle_completion(completion)?,
            }
        }
    }

    fn handle_message(
        &mut self,
        message: Message,
        drivers: &mut FuturesUnordered<LocalBoxFuture<'static, DriverCompletion>>,
    ) -> Result<()> {
        if let Message::Start { driver, reply } = message {
            let outcome = self.start(driver, drivers);
            let _ = reply.send(outcome);
            return Ok(());
        }

        if let Message::Resume {
            swap_id,
            driver,
            reply,
        } = message
        {
            let outcome = self.register(
                NewDriver::Resume {
                    swap_id,
                    factory: driver,
                },
                drivers,
            );
            let _ = reply.send(outcome);
            return Ok(());
        }

        if let Message::FinishInitiation { swap_id, reply } = message {
            let outcome = self.finish_initiation(swap_id);
            let _ = reply.send(outcome);
            return Ok(());
        }

        if let Message::WakeRetry {
            swap_id,
            retry_id,
            reply,
        } = message
        {
            let outcome = self.wake_retry(swap_id, retry_id);
            let _ = reply.send(outcome);
            return Ok(());
        }

        if let Message::BeginRetry {
            swap_id,
            retry_id,
            reply,
        } = message
        {
            let outcome = self.begin_retry(swap_id, retry_id);
            let _ = reply.send(outcome);
            return Ok(());
        }

        if let Message::FinishRetry { swap_id, reply } = message {
            let outcome = self.finish_retry(swap_id);
            let _ = reply.send(outcome);
            return Ok(());
        }

        if let Message::Cancel {
            swap_id,
            run_id,
            setup,
            reply,
        } = message
        {
            let outcome = self.cancel(swap_id, run_id, setup);
            let _ = reply.send(outcome);
            return Ok(());
        }

        if let Message::Snapshot { reply } = message {
            let _ = reply.send(self.snapshot());
            return Ok(());
        }

        if let Message::Announce { reply } = message {
            self.emitter.emit(EngineEvent::SwapDrivers(self.snapshot()));
            let _ = reply.send(());
            return Ok(());
        }

        if let Message::BeginWalletReplacement { reply } = message {
            let outcome = self.begin_wallet_replacement();
            let _ = reply.send(outcome);
            return Ok(());
        }

        let Message::EndWalletReplacement = message else {
            unreachable!("all other actor messages returned above");
        };
        anyhow::ensure!(
            self.wallet_replacement,
            "The wallet-replacement guard was released when no replacement was active"
        );
        self.wallet_replacement = false;
        Ok(())
    }

    fn start(
        &mut self,
        driver: StartFactory,
        drivers: &mut FuturesUnordered<LocalBoxFuture<'static, DriverCompletion>>,
    ) -> Result<StartIdentity> {
        if let Some(active) = self.active_initiation {
            bail!(RegistryError::AlreadyInitiating { active });
        }

        let start = StartIdentity {
            swap_id: Uuid::new_v4(),
            flow_id: Uuid::new_v4(),
        };
        self.active_initiation = Some(start.swap_id);
        let driver = NewDriver::Start {
            identity: start,
            factory: driver,
        };
        if let Err(error) = self.register(driver, drivers) {
            self.active_initiation = None;
            return Err(error).context("Failed to register the initiating swap driver");
        }

        Ok(start)
    }

    fn register(
        &mut self,
        driver: NewDriver,
        drivers: &mut FuturesUnordered<LocalBoxFuture<'static, DriverCompletion>>,
    ) -> Result<DriverIdentity> {
        let identity = driver.identity();
        if self.wallet_replacement {
            bail!(RegistryError::WalletReplacement);
        }
        if self.entries.contains_key(&identity.swap_id) {
            bail!("Swap {} already has a driver", identity.swap_id);
        }

        let (cancel, signal) = oneshot::channel();
        let (retry_wake, wakes) = mpsc::unbounded();
        let future = driver.build(DriverCancellation {
            signal,
            retry: DriverRetryControl {
                swap_id: identity.swap_id,
                sender: self.sender.clone(),
                wakes,
            },
        })?;
        let phase = if matches!(identity.kind, DriverKind::Start { .. }) {
            LivePhase::Initiating
        } else {
            LivePhase::Running
        };
        self.entries.insert(
            identity.swap_id,
            DriverEntry {
                identity,
                state: EntryState::Live { cancel, phase },
                retry_wake,
            },
        );
        self.emitter.emit(EngineEvent::SwapDriverTransition(
            identity.transition(SwapDriverTransitionKind::Started),
        ));
        if let DriverKind::Start { flow_id } = identity.kind {
            emit_swap_start_step(
                &self.emitter,
                &flow_id.to_string(),
                SwapStartStep::Starting {
                    swap_id: identity.swap_id.to_string(),
                },
            );
        }
        drivers.push(
            async move {
                tracing::info!(
                    target: "moksha_engine",
                    resume = matches!(identity.kind, DriverKind::Resume),
                    "Swap driver started"
                );
                DriverCompletion {
                    swap_id: identity.swap_id,
                    outcome: future.await,
                }
            }
            .instrument(swap_span(identity.swap_id))
            .boxed_local(),
        );

        Ok(identity)
    }

    fn finish_initiation(&mut self, swap_id: Uuid) -> Result<()> {
        let active = self
            .active_initiation
            .with_context(|| format!("Swap {swap_id} has no initiation lock to release"))?;
        anyhow::ensure!(
            active == swap_id,
            "Cannot release swap initiation lock for {swap_id}; current initiation is {active}"
        );
        let entry = self
            .entries
            .get_mut(&swap_id)
            .with_context(|| format!("Swap {swap_id} has no initiating driver"))?;
        let EntryState::Live {
            phase: phase @ LivePhase::Initiating,
            ..
        } = &mut entry.state
        else {
            bail!("Swap {swap_id} is not in its initiation phase");
        };

        swap_span(swap_id)
            .in_scope(|| tracing::info!(target: "moksha_engine", "Swap initiation finished"));
        self.active_initiation = None;
        *phase = LivePhase::Running;
        self.emitter.emit(EngineEvent::SwapDriverTransition(
            entry.identity.transition(SwapDriverTransitionKind::Running),
        ));
        Ok(())
    }

    fn begin_retry(&mut self, swap_id: Uuid, retry_id: Uuid) -> Result<()> {
        let entry = self
            .entries
            .get_mut(&swap_id)
            .with_context(|| format!("Swap {swap_id} has no running driver"))?;
        let EntryState::Live {
            phase: phase @ LivePhase::Running,
            ..
        } = &mut entry.state
        else {
            bail!(
                "Swap {swap_id} cannot enter retry backoff from phase {:?}",
                entry.state.wire()
            );
        };
        *phase = LivePhase::WaitingRetry(retry_id);
        self.emitter.emit(EngineEvent::SwapDriverTransition(
            entry
                .identity
                .transition(SwapDriverTransitionKind::WaitingRetry),
        ));
        Ok(())
    }

    fn wake_retry(&mut self, swap_id: Uuid, expected: Uuid) -> Result<()> {
        let entry = self
            .entries
            .get_mut(&swap_id)
            .with_context(|| format!("Swap {swap_id} has no running driver"))?;
        let EntryState::Live { phase, .. } = &mut entry.state else {
            bail!("Swap {swap_id} already has a driver and is not waiting to retry");
        };
        if *phase == LivePhase::WakingFromRetry {
            bail!("Swap {swap_id} is already resuming from retry backoff");
        }
        let LivePhase::WaitingRetry(retry_id) = *phase else {
            bail!("Swap {swap_id} already has a driver and is not waiting to retry");
        };
        if expected != retry_id {
            bail!("This retry wait has ended. Check the current swap before retrying.");
        }
        entry
            .retry_wake
            .unbounded_send(())
            .map_err(|_| anyhow::anyhow!("Swap {swap_id}'s retry task has already stopped"))?;
        *phase = LivePhase::WakingFromRetry;
        Ok(())
    }

    fn finish_retry(&mut self, swap_id: Uuid) -> Result<()> {
        let entry = self
            .entries
            .get_mut(&swap_id)
            .with_context(|| format!("Swap {swap_id} has no retrying driver"))?;
        let EntryState::Live {
            phase: phase @ (LivePhase::WaitingRetry(_) | LivePhase::WakingFromRetry),
            ..
        } = &mut entry.state
        else {
            bail!("Swap {swap_id} is not waiting to retry");
        };
        *phase = LivePhase::Running;
        self.emitter.emit(EngineEvent::SwapDriverTransition(
            entry.identity.transition(SwapDriverTransitionKind::Running),
        ));
        Ok(())
    }

    fn snapshot(&self) -> Vec<SwapDriverSnapshot> {
        let mut snapshot = self
            .entries
            .values()
            .map(|entry| entry.identity.snapshot(entry.state.wire()))
            .collect::<Vec<_>>();
        snapshot.sort_unstable_by(|left, right| left.swap_id.cmp(&right.swap_id));
        snapshot
    }

    fn cancel(&mut self, swap_id: Uuid, run_id: Option<Uuid>, setup: bool) -> Result<()> {
        let entry = self.entries.get_mut(&swap_id);
        if run_id.is_some() && entry.as_ref().map(|driver| driver.identity.run_id) != run_id {
            bail!(super::StaleDriver);
        }
        let entry = entry.with_context(|| format!("Swap {swap_id} has no running driver"))?;
        if setup
            && matches!(&entry.state, EntryState::Live { phase, .. } if *phase != LivePhase::Initiating)
        {
            bail!(super::SwapStarted);
        }
        let cancel = match std::mem::replace(&mut entry.state, EntryState::Stopping) {
            EntryState::Live { cancel, .. } if !cancel.is_canceled() => cancel,
            live @ EntryState::Live { .. } => {
                entry.state = live;
                bail!("Swap {swap_id} had already stopped");
            }
            EntryState::Stopping => bail!("Swap {swap_id} is already stopping"),
        };
        cancel
            .send(())
            .map_err(|_| anyhow::anyhow!("Swap {swap_id} had already stopped"))?;
        self.emitter.emit(EngineEvent::SwapDriverTransition(
            entry
                .identity
                .transition(SwapDriverTransitionKind::Stopping),
        ));

        Ok(())
    }

    fn begin_wallet_replacement(&mut self) -> Result<WalletReplacementGuard> {
        if self.wallet_replacement {
            bail!("A wallet replacement is already in progress");
        }
        if !self.entries.is_empty() {
            bail!("A wallet cannot be replaced while swap drivers are running");
        }
        let sender = self
            .sender
            .upgrade()
            .context("The swap-driver actor has no command handle")?;
        self.wallet_replacement = true;

        Ok(WalletReplacementGuard {
            sender: Rc::downgrade(&sender),
        })
    }

    fn handle_completion(&mut self, completion: DriverCompletion) -> Result<()> {
        if self.active_initiation == Some(completion.swap_id) {
            self.active_initiation = None;
        }
        let entry = self.entries.remove(&completion.swap_id).with_context(|| {
            format!(
                "Swap {} completed without a driver registration",
                completion.swap_id
            )
        })?;
        let _span = swap_span(completion.swap_id).entered();
        let terminal = match completion.outcome {
            Ok(DriverExit::Completed) => {
                match crate::setup_error::take_stop_before_lock(&completion.swap_id) {
                    Some(Some(kind)) => SwapDriverTransitionKind::StoppedBeforeLock { kind },
                    _ => SwapDriverTransitionKind::Completed,
                }
            }
            Ok(DriverExit::Cancelled) => {
                tracing::info!(target: "moksha_engine", phase = ?entry.state.wire(), "Swap driver cancelled");
                SwapDriverTransitionKind::Cancelled
            }
            Err(error) => {
                let kind = crate::setup_error::stop_reason(&error);
                let error = crate::channel::error_chain(&error);
                tracing::error!(
                    target: "moksha_engine",
                    phase = ?entry.state.wire(),
                    ?kind,
                    "Swap driver failed"
                );
                SwapDriverTransitionKind::Failed { error, kind }
            }
        };
        self.emitter.emit(EngineEvent::SwapDriverTransition(
            entry.identity.transition(terminal),
        ));

        Ok(())
    }
}
