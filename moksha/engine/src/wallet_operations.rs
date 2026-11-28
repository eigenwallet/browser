use anyhow::{bail, Context, Result};
use futures::{
    channel::{mpsc, oneshot},
    future::LocalBoxFuture,
    Future, FutureExt, StreamExt,
};
use moksha_protocol::{
    Emitter, EngineEvent, WalletOperationCompletion, WalletOperationKind, WalletOperationOutcome,
    WalletOperationStarted,
};
use std::rc::Rc;

type OperationFuture = LocalBoxFuture<'static, Result<()>>;
type OperationFactory = Box<dyn FnOnce() -> OperationFuture>;

#[derive(Clone)]
pub(crate) struct WalletOperationHandle {
    sender: Rc<mpsc::UnboundedSender<Message>>,
}

pub(crate) struct WalletOperations {
    handle: WalletOperationHandle,
    #[allow(dead_code)]
    shutdown: oneshot::Sender<()>,
}

enum Message {
    Start {
        kind: WalletOperationKind,
        operation: OperationFactory,
        reply: oneshot::Sender<Result<()>>,
    },
}

struct WalletOperationActor<E> {
    emitter: E,
    active: Option<ActiveOperation>,
}

struct ActiveOperation {
    kind: WalletOperationKind,
    future: OperationFuture,
}

enum ActorEvent {
    Message(Option<Message>),
    Completion {
        kind: WalletOperationKind,
        outcome: Result<()>,
    },
}

pub(crate) fn start<E>(emitter: E) -> WalletOperations
where
    E: Emitter + 'static,
{
    let (operations, actor) = build(emitter);
    wasm_bindgen_futures::spawn_local(actor);
    operations
}

fn build<E>(emitter: E) -> (WalletOperations, LocalBoxFuture<'static, ()>)
where
    E: Emitter + 'static,
{
    let (sender, receiver) = mpsc::unbounded();
    let sender = Rc::new(sender);
    let (shutdown, stopped) = oneshot::channel();
    let actor = WalletOperationActor {
        emitter,
        active: None,
    };
    let operations = WalletOperations {
        handle: WalletOperationHandle { sender },
        shutdown,
    };

    (operations, actor.run(receiver, stopped).boxed_local())
}

impl WalletOperations {
    pub(crate) fn handle(&self) -> WalletOperationHandle {
        self.handle.clone()
    }
}

impl WalletOperationHandle {
    pub(crate) async fn start<F, Fut>(&self, kind: WalletOperationKind, operation: F) -> Result<()>
    where
        F: FnOnce() -> Fut + 'static,
        Fut: Future<Output = Result<()>> + 'static,
    {
        let operation = Box::new(move || operation().boxed_local());
        let (reply, response) = oneshot::channel();
        self.sender
            .unbounded_send(Message::Start {
                kind,
                operation,
                reply,
            })
            .map_err(|_| anyhow::anyhow!("The wallet-operation actor has stopped"))?;
        response
            .await
            .context("The wallet-operation actor stopped without answering a start request")?
    }
}

impl<E> WalletOperationActor<E>
where
    E: Emitter,
{
    async fn run(
        mut self,
        mut messages: mpsc::UnboundedReceiver<Message>,
        shutdown: oneshot::Receiver<()>,
    ) {
        let shutdown = shutdown.fuse();
        futures::pin_mut!(shutdown);

        loop {
            let event = if let Some(active) = &mut self.active {
                futures::select_biased! {
                    _ = shutdown => return,
                    message = messages.next().fuse() => ActorEvent::Message(message),
                    outcome = (&mut active.future).fuse() => ActorEvent::Completion {
                        kind: active.kind,
                        outcome,
                    },
                }
            } else {
                futures::select_biased! {
                    _ = shutdown => return,
                    message = messages.next().fuse() => ActorEvent::Message(message),
                }
            };

            match event {
                ActorEvent::Message(Some(message)) => self.handle_message(message),
                ActorEvent::Message(None) => return,
                ActorEvent::Completion { kind, outcome } => self.handle_completion(kind, outcome),
            }
        }
    }

    fn handle_message(&mut self, message: Message) {
        let Message::Start {
            kind,
            operation,
            reply,
        } = message;
        let outcome = self.register(kind, operation);
        let _ = reply.send(outcome);
    }

    fn register(&mut self, kind: WalletOperationKind, operation: OperationFactory) -> Result<()> {
        if let Some(active) = &self.active {
            bail!("A {:?} wallet operation is already running", active.kind);
        }

        self.active = Some(ActiveOperation {
            kind,
            future: operation(),
        });
        self.emitter.emit(EngineEvent::WalletOperationStarted(
            WalletOperationStarted { operation: kind },
        ));

        Ok(())
    }

    fn handle_completion(&mut self, kind: WalletOperationKind, outcome: Result<()>) {
        self.active = None;

        let outcome = if let Err(error) = outcome {
            let error = crate::channel::error_chain(&error);
            tracing::error!(
                target: "moksha_engine",
                operation = ?kind,
                %error,
                "Wallet operation failed"
            );
            WalletOperationOutcome::Failed { error }
        } else {
            WalletOperationOutcome::Completed
        };
        self.emitter.emit(EngineEvent::WalletOperationFinished(
            WalletOperationCompletion {
                operation: kind,
                outcome,
            },
        ));
    }
}

#[cfg(test)]
mod tests;
