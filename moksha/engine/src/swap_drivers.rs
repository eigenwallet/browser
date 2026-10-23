use crate::channel::{
    emit_swap_start_step, Emitter, EngineEvent, SwapDriverKind, SwapDriverPhase,
    SwapDriverSnapshot, SwapDriverTransition, SwapDriverTransitionKind, SwapStartStep,
};
use anyhow::{bail, Context, Result};
use futures::{
    channel::{mpsc, oneshot},
    future::LocalBoxFuture,
    stream::FuturesUnordered,
    Future, FutureExt, StreamExt,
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
    phase: SwapDriverPhase,
    cancellation: Option<oneshot::Sender<()>>,
    retry_wake: mpsc::UnboundedSender<()>,
    retry_wake_sent: bool,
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
                .map(|entry| entry.identity.snapshot(entry.phase))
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
            bail!("Cannot start a second swap while swap {active} is still being initiated");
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
            bail!("A wallet replacement is in progress, so no swap driver can start");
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
            SwapDriverPhase::Initiating
        } else {
            SwapDriverPhase::Running
        };
        self.entries.insert(
            identity.swap_id,
            DriverEntry {
                identity,
                phase,
                cancellation: Some(cancel),
                retry_wake,
                retry_wake_sent: false,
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
        anyhow::ensure!(
            entry.phase == SwapDriverPhase::Initiating,
            "Swap {swap_id} is not in its initiation phase"
        );

        tracing::debug!(target: "moksha_engine", %swap_id, "Releasing swap initiation lock");
        self.active_initiation = None;
        entry.phase = SwapDriverPhase::Running;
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
        anyhow::ensure!(
            entry.phase == SwapDriverPhase::Running,
            "Swap {swap_id} cannot enter retry backoff from phase {:?}",
            entry.phase
        );
        entry.phase = SwapDriverPhase::WaitingRetry;
        entry.retry_wake_sent = false;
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
        anyhow::ensure!(
            entry.phase == SwapDriverPhase::WaitingRetry,
            "Swap {swap_id} already has a driver and is not waiting to retry"
        );
        anyhow::ensure!(
            !entry.retry_wake_sent,
            "Swap {swap_id} is already resuming from retry backoff"
        );
        entry
            .retry_wake
            .unbounded_send(())
            .map_err(|_| anyhow::anyhow!("Swap {swap_id}'s retry task has already stopped"))?;
        entry.retry_wake_sent = true;
        Ok(entry.identity)
    }

    fn finish_retry(&mut self, swap_id: Uuid) -> Result<()> {
        let entry = self
            .entries
            .get_mut(&swap_id)
            .with_context(|| format!("Swap {swap_id} has no retrying driver"))?;
        anyhow::ensure!(
            entry.phase == SwapDriverPhase::WaitingRetry,
            "Swap {swap_id} is not waiting to retry"
        );
        entry.phase = SwapDriverPhase::Running;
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
        let cancellation = entry
            .cancellation
            .take()
            .with_context(|| format!("Swap {swap_id} is already stopping"))?;
        cancellation
            .send(())
            .map_err(|_| anyhow::anyhow!("Swap {swap_id} had already stopped"))?;
        entry.phase = SwapDriverPhase::Stopping;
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
            Ok(DriverExit::Completed) => SwapDriverTransitionKind::Completed,
            Ok(DriverExit::Cancelled) => SwapDriverTransitionKind::Cancelled,
            Err(error) => {
                let error = crate::channel::error_chain(&error);
                tracing::error!(
                    target: "moksha_engine",
                    swap_id = %completion.swap_id,
                    %error,
                    "Swap driver failed"
                );
                SwapDriverTransitionKind::Failed { error }
            }
        };
        self.emitter.emit(EngineEvent::SwapDriverTransition(
            entry.identity.transition(terminal),
        ));

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures::{executor::LocalPool, task::LocalSpawnExt};
    use std::{cell::RefCell, future::pending};

    #[derive(Clone, Default)]
    struct RecordingEmitter {
        transitions: Rc<RefCell<Vec<SwapDriverTransition>>>,
        starts: Rc<RefCell<Vec<(String, String)>>>,
    }

    impl Emitter for RecordingEmitter {
        fn emit(&self, event: EngineEvent) {
            if let EngineEvent::SwapDriverTransition(transition) = event {
                self.transitions.borrow_mut().push(transition);
                return;
            }

            if let EngineEvent::SwapStart(request) = event {
                let SwapStartStep::Starting { swap_id } = request.step else {
                    return;
                };
                self.starts.borrow_mut().push((request.flow_id, swap_id));
            }
        }
    }

    fn run_actor_test<F, Fut>(test: F)
    where
        F: FnOnce(SwapDrivers, RecordingEmitter) -> Fut,
        Fut: Future<Output = ()>,
    {
        let emitter = RecordingEmitter::default();
        let (drivers, actor) = build(emitter.clone());
        let actor_outcome = Rc::new(RefCell::new(None));
        let recorded_outcome = actor_outcome.clone();
        let mut pool = LocalPool::new();
        pool.spawner()
            .spawn_local(async move {
                recorded_outcome.borrow_mut().replace(actor.await);
            })
            .expect("the actor should spawn");

        pool.run_until(test(drivers, emitter));
        pool.run_until_stalled();

        let outcome = actor_outcome
            .borrow_mut()
            .take()
            .expect("dropping the owner should stop the actor");
        outcome.expect("the actor should stop cleanly");
    }

    fn cancellation_driver(
        _identity: DriverIdentity,
        mut cancellation: DriverCancellation,
    ) -> impl Future<Output = Result<DriverExit>> {
        async move {
            cancellation
                .signalled()
                .await
                .context("The cancellation sender disappeared")?;
            Ok(DriverExit::Cancelled)
        }
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn two_resumed_swap_ids_are_registered_together() {
        run_actor_test(|drivers, _emitter| async move {
            let handle = drivers.handle();
            let first_id = Uuid::new_v4();
            let first = handle
                .resume(first_id, |_, _| pending())
                .await
                .expect("the first driver should register");
            let second_id = Uuid::new_v4();
            let second = handle
                .resume(second_id, |_, _| pending())
                .await
                .expect("the second driver should register");
            let snapshot = handle.snapshot().await.expect("the snapshot should arrive");

            assert_eq!(first.swap_id, first_id);
            assert_eq!(second.swap_id, second_id);
            assert_eq!(snapshot.len(), 2);
            assert!(snapshot
                .iter()
                .any(|entry| entry.swap_id == first.swap_id.to_string()));
            assert!(snapshot
                .iter()
                .any(|entry| entry.swap_id == second.swap_id.to_string()));
        });
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn a_second_initiation_is_rejected_until_the_first_reaches_run() {
        run_actor_test(|drivers, _emitter| async move {
            let handle = drivers.handle();
            let builds = Rc::new(RefCell::new(0_u8));
            let first_builds = builds.clone();
            let first = handle
                .start(move |_, _| {
                    *first_builds.borrow_mut() += 1;
                    pending()
                })
                .await
                .expect("the first initiation should register");
            let second_builds = builds.clone();
            let error = handle
                .start(move |_, _| {
                    *second_builds.borrow_mut() += 1;
                    pending()
                })
                .await
                .expect_err("a concurrent initiation should be rejected");

            assert_eq!(*builds.borrow(), 1);
            assert!(error.to_string().contains("Cannot start a second swap"));

            let resumed_id = Uuid::new_v4();
            handle
                .resume(resumed_id, |_, _| pending())
                .await
                .expect("a resume should bypass the initiation lock");

            handle
                .finish_initiation(first.swap_id)
                .await
                .expect("the first initiation should reach Run");
            handle
                .start(|_, _| pending())
                .await
                .expect("the next initiation should now register");
        });
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn duplicate_resume_is_rejected_before_its_future_is_built() {
        run_actor_test(|drivers, _emitter| async move {
            let handle = drivers.handle();
            let swap_id = Uuid::new_v4();
            let builds = Rc::new(RefCell::new(0_u8));
            let first_builds = builds.clone();
            handle
                .resume(swap_id, move |_, _| {
                    *first_builds.borrow_mut() += 1;
                    pending()
                })
                .await
                .expect("the first resume should register");
            let second_builds = builds.clone();
            let error = handle
                .resume(swap_id, move |_, _| {
                    *second_builds.borrow_mut() += 1;
                    pending()
                })
                .await
                .expect_err("the duplicate resume should be rejected");

            assert_eq!(*builds.borrow(), 1);
            assert!(error.to_string().contains("already has a driver"));
        });
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn cancelling_one_driver_leaves_the_other_running() {
        run_actor_test(|drivers, _emitter| async move {
            let handle = drivers.handle();
            let (finish_first, first_finished) = oneshot::channel();
            let first = handle
                .resume(Uuid::new_v4(), move |_, mut cancellation| async move {
                    cancellation
                        .signalled()
                        .await
                        .context("The cancellation sender disappeared")?;
                    first_finished
                        .await
                        .context("The test completion signal vanished")?;
                    Ok(DriverExit::Cancelled)
                })
                .await
                .expect("the first driver should register");
            let second = handle
                .resume(Uuid::new_v4(), cancellation_driver)
                .await
                .expect("the second driver should register");

            handle
                .cancel(first.swap_id)
                .await
                .expect("the first driver should accept cancellation");
            let snapshot = handle.snapshot().await.expect("the snapshot should arrive");

            assert_eq!(snapshot.len(), 2);
            assert_eq!(
                snapshot
                    .iter()
                    .find(|entry| entry.swap_id == first.swap_id.to_string())
                    .expect("the first entry should remain until completion")
                    .phase,
                SwapDriverPhase::Stopping
            );
            assert_eq!(
                snapshot
                    .iter()
                    .find(|entry| entry.swap_id == second.swap_id.to_string())
                    .expect("the second entry should remain registered")
                    .phase,
                SwapDriverPhase::Running
            );

            assert!(
                handle
                    .resume(first.swap_id, |_, _| pending())
                    .await
                    .is_err(),
                "a stopping driver must retain its slot until persistence settles"
            );
            assert!(handle.begin_wallet_replacement().await.is_err());

            finish_first
                .send(())
                .expect("the stopping driver should be released");
        });
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn a_terminal_driver_is_removed_from_the_registry() {
        run_actor_test(|drivers, emitter| async move {
            let handle = drivers.handle();
            let (finish, finished) = oneshot::channel();
            let identity = handle
                .start(move |_, _| async move {
                    finished
                        .await
                        .context("The test completion signal vanished")?;
                    Ok(DriverExit::Completed)
                })
                .await
                .expect("the driver should register");
            finish.send(()).expect("the driver should be released");

            futures::future::poll_fn(|cx| {
                let completed = emitter.transitions.borrow().iter().any(|transition| {
                    transition.swap_id == identity.swap_id.to_string()
                        && transition.transition == SwapDriverTransitionKind::Completed
                });
                if completed {
                    return std::task::Poll::Ready(());
                }
                cx.waker().wake_by_ref();
                std::task::Poll::Pending
            })
            .await;

            assert!(handle
                .snapshot()
                .await
                .expect("the snapshot should arrive")
                .is_empty());
        });
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn wallet_replacement_and_driver_registration_exclude_each_other() {
        run_actor_test(|drivers, _emitter| async move {
            let handle = drivers.handle();
            let guard = handle
                .begin_wallet_replacement()
                .await
                .expect("an empty registry should admit wallet replacement");
            assert!(handle.start(|_, _| pending()).await.is_err());
            drop(guard);

            let driver = handle
                .start(cancellation_driver)
                .await
                .expect("registration should resume after replacement");
            assert!(handle.begin_wallet_replacement().await.is_err());
            handle
                .cancel(driver.swap_id)
                .await
                .expect("the driver should accept cancellation");
        });
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn start_installs_and_announces_the_entry_before_replying() {
        run_actor_test(|drivers, emitter| async move {
            let handle = drivers.handle();
            let identity = handle
                .start(|_, _| pending())
                .await
                .expect("the driver should register");

            assert_eq!(
                *emitter.transitions.borrow(),
                vec![identity.transition(SwapDriverTransitionKind::Started)]
            );
            let DriverKind::Start { flow_id } = identity.kind else {
                panic!("the actor returned a resume identity for a start request");
            };
            assert_eq!(
                *emitter.starts.borrow(),
                vec![(flow_id.to_string(), identity.swap_id.to_string())]
            );
            assert_eq!(
                handle.snapshot().await.expect("the snapshot should arrive"),
                vec![identity.snapshot(SwapDriverPhase::Initiating)]
            );
        });
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn resume_wakes_retry_backoff_without_building_a_second_driver() {
        run_actor_test(|drivers, _emitter| async move {
            let handle = drivers.handle();
            let swap_id = Uuid::new_v4();
            let builds = Rc::new(RefCell::new(0_u8));
            let first_builds = builds.clone();
            let (waiting, wait_started) = oneshot::channel();
            handle
                .resume(swap_id, move |_, cancellation| {
                    *first_builds.borrow_mut() += 1;
                    let (_, mut retry) = cancellation.into_parts();
                    async move {
                        retry
                            .wait(Duration::from_secs(60), || {
                                waiting.send(()).expect("announce retry wait");
                            })
                            .await?;
                        Ok(DriverExit::Completed)
                    }
                })
                .await
                .expect("the driver should register");
            wait_started.await.expect("the retry wait should start");

            let second_builds = builds.clone();
            handle
                .resume(swap_id, move |_, _| {
                    *second_builds.borrow_mut() += 1;
                    pending()
                })
                .await
                .expect("resume should wake the pending retry");

            assert_eq!(*builds.borrow(), 1);
        });
    }
}
