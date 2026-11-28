use crate::channel::emit_swap_start_step;
use anyhow::{bail, Context, Result};
use futures::{
    channel::{mpsc, oneshot},
    future::LocalBoxFuture,
    stream::FuturesUnordered,
    Future, FutureExt, StreamExt,
};
use moksha_protocol::{
    Emitter, EngineEvent, SwapDriverKind, SwapDriverPhase, SwapDriverSnapshot,
    SwapDriverTransition, SwapDriverTransitionKind, SwapStartStep,
};
use std::{
    collections::HashMap,
    rc::{Rc, Weak},
    time::Duration,
};
use uuid::Uuid;

type DriverFuture = LocalBoxFuture<'static, Result<DriverExit>>;
type DriverFactory = Box<dyn FnOnce(DriverIdentity, DriverCancellation) -> DriverFuture>;

#[derive(Clone)]
pub(crate) struct SwapDriverHandle {
    sender: Rc<mpsc::UnboundedSender<Message>>,
}

pub(crate) struct SwapDrivers {
    #[allow(dead_code)]
    handle: SwapDriverHandle,
    #[allow(dead_code)]
    shutdown: oneshot::Sender<()>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct DriverIdentity {
    pub(crate) swap_id: Uuid,
    pub(crate) kind: DriverKind,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DriverKind {
    Start { flow_id: Uuid },
    Resume,
}

impl DriverIdentity {
    fn wire_parts(self) -> (SwapDriverKind, Option<String>) {
        match self.kind {
            DriverKind::Start { flow_id } => (SwapDriverKind::Start, Some(flow_id.to_string())),
            DriverKind::Resume => (SwapDriverKind::Resume, None),
        }
    }

    fn snapshot(self, phase: SwapDriverPhase) -> SwapDriverSnapshot {
        let (kind, flow_id) = self.wire_parts();
        SwapDriverSnapshot {
            swap_id: self.swap_id.to_string(),
            kind,
            flow_id,
            phase,
        }
    }

    fn transition(self, transition: SwapDriverTransitionKind) -> SwapDriverTransition {
        let (kind, flow_id) = self.wire_parts();
        SwapDriverTransition {
            swap_id: self.swap_id.to_string(),
            kind,
            flow_id,
            transition,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DriverExit {
    Completed,
    Cancelled,
}

#[derive(Debug, thiserror::Error)]
pub(crate) enum RegistryError {
    #[error("Cannot start a second swap while swap {active} is still being initiated")]
    AlreadyInitiating { active: Uuid },
    #[error("A wallet replacement is in progress, so no swap driver can start")]
    WalletReplacement,
}

pub(crate) struct DriverCancellation {
    signal: oneshot::Receiver<()>,
    retry: DriverRetryControl,
}

pub(crate) struct DriverRetryControl {
    swap_id: Uuid,
    sender: Weak<mpsc::UnboundedSender<Message>>,
    wakes: mpsc::UnboundedReceiver<()>,
}

pub(crate) struct WalletReplacementGuard {
    sender: Weak<mpsc::UnboundedSender<Message>>,
}

enum Message {
    Start {
        driver: DriverFactory,
        reply: oneshot::Sender<Result<DriverIdentity>>,
    },
    Resume {
        swap_id: Uuid,
        driver: DriverFactory,
        reply: oneshot::Sender<Result<DriverIdentity>>,
    },
    FinishInitiation {
        swap_id: Uuid,
        reply: oneshot::Sender<Result<()>>,
    },
    BeginRetry {
        swap_id: Uuid,
        reply: oneshot::Sender<Result<()>>,
    },
    FinishRetry {
        swap_id: Uuid,
        reply: oneshot::Sender<Result<()>>,
    },
    Cancel {
        swap_id: Uuid,
        reply: oneshot::Sender<Result<()>>,
    },
    Snapshot {
        reply: oneshot::Sender<Vec<SwapDriverSnapshot>>,
    },
    BeginWalletReplacement {
        reply: oneshot::Sender<Result<WalletReplacementGuard>>,
    },
    EndWalletReplacement,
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
    WaitingRetry,
    WakingFromRetry,
}

impl EntryState {
    fn wire(&self) -> SwapDriverPhase {
        match self {
            Self::Live { phase, .. } => match phase {
                LivePhase::Initiating => SwapDriverPhase::Initiating,
                LivePhase::Running => SwapDriverPhase::Running,
                LivePhase::WaitingRetry | LivePhase::WakingFromRetry => {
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

pub(crate) fn start<E>(emitter: E) -> SwapDrivers
where
    E: Emitter + 'static,
{
    let (drivers, actor) = build(emitter);
    wasm_bindgen_futures::spawn_local(async move {
        if let Err(error) = actor.await {
            tracing::error!(
                target: "moksha_engine",
                error = %format!("{error:#}"),
                "The swap-driver actor stopped unexpectedly"
            );
        }
    });
    drivers
}

fn build<E>(emitter: E) -> (SwapDrivers, LocalBoxFuture<'static, Result<()>>)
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
        handle: SwapDriverHandle { sender },
        shutdown,
    };

    (drivers, actor.run(receiver, stopped).boxed_local())
}

impl SwapDrivers {
    pub(crate) fn handle(&self) -> SwapDriverHandle {
        self.handle.clone()
    }
}

impl SwapDriverHandle {
    pub(crate) async fn start<F, Fut>(&self, driver: F) -> Result<DriverIdentity>
    where
        F: FnOnce(DriverIdentity, DriverCancellation) -> Fut + 'static,
        Fut: Future<Output = Result<DriverExit>> + 'static,
    {
        let driver =
            Box::new(move |identity, cancellation| driver(identity, cancellation).boxed_local());
        let (reply, response) = oneshot::channel();
        self.sender
            .unbounded_send(Message::Start { driver, reply })
            .map_err(|_| anyhow::anyhow!("The swap-driver actor has stopped"))?;
        response
            .await
            .context("The swap-driver actor stopped without answering a start request")?
    }

    pub(crate) async fn resume<F, Fut>(&self, swap_id: Uuid, driver: F) -> Result<DriverIdentity>
    where
        F: FnOnce(DriverIdentity, DriverCancellation) -> Fut + 'static,
        Fut: Future<Output = Result<DriverExit>> + 'static,
    {
        let driver =
            Box::new(move |identity, cancellation| driver(identity, cancellation).boxed_local());
        let (reply, response) = oneshot::channel();
        self.sender
            .unbounded_send(Message::Resume {
                swap_id,
                driver,
                reply,
            })
            .map_err(|_| anyhow::anyhow!("The swap-driver actor has stopped"))?;
        response
            .await
            .context("The swap-driver actor stopped without answering a resume request")?
    }

    pub(crate) async fn finish_initiation(&self, swap_id: Uuid) -> Result<()> {
        let (reply, response) = oneshot::channel();
        self.sender
            .unbounded_send(Message::FinishInitiation { swap_id, reply })
            .map_err(|_| anyhow::anyhow!("The swap-driver actor has stopped"))?;
        response
            .await
            .context("The swap-driver actor stopped while finishing swap initiation")?
    }

    pub(crate) async fn cancel(&self, swap_id: Uuid) -> Result<()> {
        let (reply, response) = oneshot::channel();
        self.sender
            .unbounded_send(Message::Cancel { swap_id, reply })
            .map_err(|_| anyhow::anyhow!("The swap-driver actor has stopped"))?;
        response
            .await
            .context("The swap-driver actor stopped without answering a cancellation request")?
    }

    pub(crate) async fn snapshot(&self) -> Result<Vec<SwapDriverSnapshot>> {
        let (reply, response) = oneshot::channel();
        self.sender
            .unbounded_send(Message::Snapshot { reply })
            .map_err(|_| anyhow::anyhow!("The swap-driver actor has stopped"))?;
        response
            .await
            .context("The swap-driver actor stopped without returning its snapshot")
    }

    pub(crate) async fn begin_wallet_replacement(&self) -> Result<WalletReplacementGuard> {
        let (reply, response) = oneshot::channel();
        self.sender
            .unbounded_send(Message::BeginWalletReplacement { reply })
            .map_err(|_| anyhow::anyhow!("The swap-driver actor has stopped"))?;
        response
            .await
            .context("The swap-driver actor stopped without answering a wallet replacement")?
    }
}

impl DriverCancellation {
    #[cfg(test)]
    pub(crate) fn signalled(&mut self) -> &mut oneshot::Receiver<()> {
        &mut self.signal
    }

    pub(crate) fn into_parts(self) -> (oneshot::Receiver<()>, DriverRetryControl) {
        (self.signal, self.retry)
    }
}

impl DriverRetryControl {
    pub(crate) async fn wait(&mut self, duration: Duration, announce: impl FnOnce()) -> Result<()> {
        self.transition(true)
            .await
            .context("Failed to mark the swap as waiting to retry")?;
        announce();

        let delay = futures_timer::Delay::new(duration).fuse();
        futures::pin_mut!(delay);
        futures::select_biased! {
            wake = self.wakes.next().fuse() => {
                wake.context("The swap-driver actor dropped the retry wake-up sender")?;
            },
            _ = delay => {},
        }

        self.transition(false)
            .await
            .context("Failed to mark the retry wait as finished")
    }

    async fn transition(&self, waiting: bool) -> Result<()> {
        let sender = self
            .sender
            .upgrade()
            .context("The swap-driver actor has stopped")?;
        let (reply, response) = oneshot::channel();
        let message = if waiting {
            Message::BeginRetry {
                swap_id: self.swap_id,
                reply,
            }
        } else {
            Message::FinishRetry {
                swap_id: self.swap_id,
                reply,
            }
        };
        sender
            .unbounded_send(message)
            .map_err(|_| anyhow::anyhow!("The swap-driver actor has stopped"))?;
        response
            .await
            .context("The swap-driver actor stopped during a retry transition")?
    }
}

#[cfg(test)]
pub(crate) fn test_cancellation() -> (oneshot::Sender<()>, DriverCancellation) {
    let (sender, signal) = oneshot::channel();
    let (actor_sender, _actor_messages) = mpsc::unbounded();
    let actor_sender = Rc::new(actor_sender);
    let (_retry_wake, wakes) = mpsc::unbounded();

    (
        sender,
        DriverCancellation {
            signal,
            retry: DriverRetryControl {
                swap_id: Uuid::nil(),
                sender: Rc::downgrade(&actor_sender),
                wakes,
            },
        },
    )
}

impl Drop for WalletReplacementGuard {
    fn drop(&mut self) {
        let Some(sender) = self.sender.upgrade() else {
            return;
        };
        let _ = sender.unbounded_send(Message::EndWalletReplacement);
    }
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
            let outcome = if self.entries.contains_key(&swap_id) {
                self.wake_retry(swap_id)
            } else {
                let identity = DriverIdentity {
                    swap_id,
                    kind: DriverKind::Resume,
                };
                self.register(identity, driver, drivers).map(|()| identity)
            };
            let _ = reply.send(outcome);
            return Ok(());
        }

        if let Message::FinishInitiation { swap_id, reply } = message {
            let outcome = self.finish_initiation(swap_id);
            let _ = reply.send(outcome);
            return Ok(());
        }

        if let Message::BeginRetry { swap_id, reply } = message {
            let outcome = self.begin_retry(swap_id);
            let _ = reply.send(outcome);
            return Ok(());
        }

        if let Message::FinishRetry { swap_id, reply } = message {
            let outcome = self.finish_retry(swap_id);
            let _ = reply.send(outcome);
            return Ok(());
        }

        if let Message::Cancel { swap_id, reply } = message {
            let outcome = self.cancel(swap_id);
            let _ = reply.send(outcome);
            return Ok(());
        }

        if let Message::Snapshot { reply } = message {
            let mut snapshot = self
                .entries
                .values()
                .map(|entry| entry.identity.snapshot(entry.state.wire()))
                .collect::<Vec<_>>();
            snapshot.sort_unstable_by(|left, right| left.swap_id.cmp(&right.swap_id));
            let _ = reply.send(snapshot);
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
        driver: DriverFactory,
        drivers: &mut FuturesUnordered<LocalBoxFuture<'static, DriverCompletion>>,
    ) -> Result<DriverIdentity> {
        if let Some(active) = self.active_initiation {
            bail!(RegistryError::AlreadyInitiating { active });
        }

        let identity = DriverIdentity {
            swap_id: Uuid::new_v4(),
            kind: DriverKind::Start {
                flow_id: Uuid::new_v4(),
            },
        };
        tracing::debug!(
            target: "moksha_engine",
            swap_id = %identity.swap_id,
            "Acquiring swap initiation lock"
        );
        self.active_initiation = Some(identity.swap_id);
        if let Err(error) = self.register(identity, driver, drivers) {
            self.active_initiation = None;
            return Err(error).context("Failed to register the initiating swap driver");
        }

        Ok(identity)
    }

    fn register(
        &mut self,
        identity: DriverIdentity,
        driver: DriverFactory,
        drivers: &mut FuturesUnordered<LocalBoxFuture<'static, DriverCompletion>>,
    ) -> Result<()> {
        if self.wallet_replacement {
            bail!(RegistryError::WalletReplacement);
        }
        if self.entries.contains_key(&identity.swap_id) {
            bail!("Swap {} already has a driver", identity.swap_id);
        }

        let (cancel, signal) = oneshot::channel();
        let (retry_wake, wakes) = mpsc::unbounded();
        let future = driver(
            identity,
            DriverCancellation {
                signal,
                retry: DriverRetryControl {
                    swap_id: identity.swap_id,
                    sender: self.sender.clone(),
                    wakes,
                },
            },
        );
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
                DriverCompletion {
                    swap_id: identity.swap_id,
                    outcome: future.await,
                }
            }
            .boxed_local(),
        );

        Ok(())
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

        tracing::debug!(target: "moksha_engine", %swap_id, "Releasing swap initiation lock");
        self.active_initiation = None;
        *phase = LivePhase::Running;
        self.emitter.emit(EngineEvent::SwapDriverTransition(
            entry.identity.transition(SwapDriverTransitionKind::Running),
        ));
        Ok(())
    }

    fn begin_retry(&mut self, swap_id: Uuid) -> Result<()> {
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
        *phase = LivePhase::WaitingRetry;
        self.emitter.emit(EngineEvent::SwapDriverTransition(
            entry
                .identity
                .transition(SwapDriverTransitionKind::WaitingRetry),
        ));
        Ok(())
    }

    fn wake_retry(&mut self, swap_id: Uuid) -> Result<DriverIdentity> {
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
        anyhow::ensure!(
            *phase == LivePhase::WaitingRetry,
            "Swap {swap_id} already has a driver and is not waiting to retry"
        );
        entry
            .retry_wake
            .unbounded_send(())
            .map_err(|_| anyhow::anyhow!("Swap {swap_id}'s retry task has already stopped"))?;
        *phase = LivePhase::WakingFromRetry;
        Ok(entry.identity)
    }

    fn finish_retry(&mut self, swap_id: Uuid) -> Result<()> {
        let entry = self
            .entries
            .get_mut(&swap_id)
            .with_context(|| format!("Swap {swap_id} has no retrying driver"))?;
        let EntryState::Live {
            phase: phase @ (LivePhase::WaitingRetry | LivePhase::WakingFromRetry),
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

    fn cancel(&mut self, swap_id: Uuid) -> Result<()> {
        let entry = self
            .entries
            .get_mut(&swap_id)
            .with_context(|| format!("Swap {swap_id} has no running driver"))?;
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
            tracing::debug!(
                target: "moksha_engine",
                swap_id = %completion.swap_id,
                "Releasing swap initiation lock after driver exit"
            );
            self.active_initiation = None;
        }
        let entry = self.entries.remove(&completion.swap_id).with_context(|| {
            format!(
                "Swap {} completed without a driver registration",
                completion.swap_id
            )
        })?;
        let terminal = match completion.outcome {
            Ok(DriverExit::Completed) => {
                match crate::setup_error::take_stop_before_lock(&completion.swap_id) {
                    Some(Some(kind)) => SwapDriverTransitionKind::StoppedBeforeLock { kind },
                    _ => SwapDriverTransitionKind::Completed,
                }
            }
            Ok(DriverExit::Cancelled) => SwapDriverTransitionKind::Cancelled,
            Err(error) => {
                let kind = crate::setup_error::stop_reason(&error);
                let error = crate::channel::error_chain(&error);
                tracing::error!(
                    target: "moksha_engine",
                    swap_id = %completion.swap_id,
                    %error,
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

#[cfg(test)]
mod tests;
