use actor::build;
use anyhow::{Context, Result};
use futures::{
    channel::{mpsc, oneshot},
    future::LocalBoxFuture,
    Future, FutureExt, StreamExt,
};
use moksha_protocol::{
    Emitter, SwapDriverKind, SwapDriverPhase, SwapDriverSnapshot, SwapDriverTransition,
    SwapDriverTransitionKind,
};
use std::{
    rc::{Rc, Weak},
    time::Duration,
};
use uuid::Uuid;

type DriverFuture = LocalBoxFuture<'static, Result<DriverExit>>;
type StartFactory = Box<dyn FnOnce(StartIdentity, DriverCancellation) -> DriverFuture>;
type ResumeFactory = Box<dyn FnOnce(Uuid, DriverCancellation) -> DriverFuture>;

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
pub(crate) struct StartIdentity {
    pub(crate) swap_id: Uuid,
    pub(crate) flow_id: Uuid,
}

impl From<StartIdentity> for DriverIdentity {
    fn from(start: StartIdentity) -> Self {
        Self {
            swap_id: start.swap_id,
            kind: DriverKind::Start {
                flow_id: start.flow_id,
            },
        }
    }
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
        driver: StartFactory,
        reply: oneshot::Sender<Result<StartIdentity>>,
    },
    Resume {
        swap_id: Uuid,
        driver: ResumeFactory,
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

impl SwapDrivers {
    pub(crate) fn handle(&self) -> SwapDriverHandle {
        self.handle.clone()
    }
}

impl SwapDriverHandle {
    pub(crate) async fn start<F, Fut>(&self, driver: F) -> Result<StartIdentity>
    where
        F: FnOnce(StartIdentity, DriverCancellation) -> Fut + 'static,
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
        F: FnOnce(Uuid, DriverCancellation) -> Fut + 'static,
        Fut: Future<Output = Result<DriverExit>> + 'static,
    {
        let driver =
            Box::new(move |swap_id, cancellation| driver(swap_id, cancellation).boxed_local());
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

mod actor;
#[cfg(test)]
mod tests;
