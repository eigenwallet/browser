use crate::channel::{
    Emitter, EngineEvent, WalletOperationCompletion, WalletOperationKind, WalletOperationOutcome,
    WalletOperationStarted,
};
use anyhow::{bail, Context, Result};
use futures::{
    channel::{mpsc, oneshot},
    future::LocalBoxFuture,
    stream::FuturesUnordered,
    Future, FutureExt, StreamExt,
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
    active: Option<WalletOperationKind>,
}

struct OperationCompletion {
    kind: WalletOperationKind,
    outcome: Result<()>,
}

enum ActorEvent {
    Message(Option<Message>),
    Completion(OperationCompletion),
}

pub(crate) fn start<E>(emitter: E) -> WalletOperations
where
    E: Emitter + 'static,
{
    let (operations, actor) = build(emitter);
    wasm_bindgen_futures::spawn_local(async move {
        if let Err(error) = actor.await {
            tracing::error!(
                target: "moksha_engine",
                error = %crate::channel::error_chain(&error),
                "The wallet-operation actor stopped unexpectedly"
            );
        }
    });
    operations
}

fn build<E>(emitter: E) -> (WalletOperations, LocalBoxFuture<'static, Result<()>>)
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
    ) -> Result<()> {
        let mut operations = FuturesUnordered::new();
        let shutdown = shutdown.fuse();
        futures::pin_mut!(shutdown);

        loop {
            let event = if operations.is_empty() {
                futures::select_biased! {
                    _ = shutdown => return Ok(()),
                    message = messages.next().fuse() => ActorEvent::Message(message),
                }
            } else {
                futures::select_biased! {
                    _ = shutdown => return Ok(()),
                    message = messages.next().fuse() => ActorEvent::Message(message),
                    completion = operations.next().fuse() => ActorEvent::Completion(
                        completion.context("The live wallet operation ended without a completion")?
                    ),
                }
            };

            match event {
                ActorEvent::Message(Some(message)) => {
                    self.handle_message(message, &mut operations);
                }
                ActorEvent::Message(None) => return Ok(()),
                ActorEvent::Completion(completion) => self.handle_completion(completion)?,
            }
        }
    }

    fn handle_message(
        &mut self,
        message: Message,
        operations: &mut FuturesUnordered<LocalBoxFuture<'static, OperationCompletion>>,
    ) {
        let Message::Start {
            kind,
            operation,
            reply,
        } = message;
        let outcome = self.register(kind, operation, operations);
        let _ = reply.send(outcome);
    }

    fn register(
        &mut self,
        kind: WalletOperationKind,
        operation: OperationFactory,
        operations: &mut FuturesUnordered<LocalBoxFuture<'static, OperationCompletion>>,
    ) -> Result<()> {
        if let Some(active) = self.active {
            bail!("A {active:?} wallet operation is already running");
        }

        let future = operation();
        self.active = Some(kind);
        operations.push(
            async move {
                OperationCompletion {
                    kind,
                    outcome: future.await,
                }
            }
            .boxed_local(),
        );
        self.emitter.emit(EngineEvent::WalletOperationStarted(
            WalletOperationStarted { operation: kind },
        ));

        Ok(())
    }

    fn handle_completion(&mut self, completion: OperationCompletion) -> Result<()> {
        let active = self
            .active
            .take()
            .context("A wallet operation completed while none was registered")?;
        anyhow::ensure!(
            active == completion.kind,
            "The {active:?} wallet operation completed as {:?}",
            completion.kind
        );

        let outcome = if let Err(error) = completion.outcome {
            let error = crate::channel::error_chain(&error);
            tracing::error!(
                target: "moksha_engine",
                operation = ?completion.kind,
                %error,
                "Wallet operation failed"
            );
            WalletOperationOutcome::Failed { error }
        } else {
            WalletOperationOutcome::Completed
        };
        self.emitter.emit(EngineEvent::WalletOperationFinished(
            WalletOperationCompletion {
                operation: completion.kind,
                outcome,
            },
        ));

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures::{executor::LocalPool, task::LocalSpawnExt};
    use std::{cell::RefCell, future::pending};

    #[derive(Default)]
    struct RecordedEvents {
        started: Vec<WalletOperationKind>,
        finished: Vec<WalletOperationCompletion>,
    }

    #[derive(Clone, Default)]
    struct RecordingEmitter(Rc<RefCell<RecordedEvents>>);

    impl Emitter for RecordingEmitter {
        fn emit(&self, event: EngineEvent) {
            let mut recorded = self.0.borrow_mut();
            match event {
                EngineEvent::WalletOperationStarted(started) => {
                    recorded.started.push(started.operation);
                }
                EngineEvent::WalletOperationFinished(completion) => {
                    recorded.finished.push(completion);
                }
                _ => {}
            }
        }
    }

    fn run_actor_test<F, Fut>(test: F)
    where
        F: FnOnce(WalletOperations, RecordingEmitter) -> Fut,
        Fut: Future<Output = ()>,
    {
        let emitter = RecordingEmitter::default();
        let (operations, actor) = build(emitter.clone());
        let actor_outcome = Rc::new(RefCell::new(None));
        let recorded_outcome = actor_outcome.clone();
        let mut pool = LocalPool::new();
        pool.spawner()
            .spawn_local(async move {
                recorded_outcome.borrow_mut().replace(actor.await);
            })
            .expect("the actor should spawn");

        pool.run_until(test(operations, emitter));
        pool.run_until_stalled();

        actor_outcome
            .borrow_mut()
            .take()
            .expect("dropping the owner should stop the actor")
            .expect("the actor should stop cleanly");
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn overlap_is_rejected_before_the_second_future_is_built() {
        run_actor_test(|operations, emitter| async move {
            let handle = operations.handle();
            handle
                .start(WalletOperationKind::Sync, || pending())
                .await
                .expect("the first operation should register");
            assert_eq!(
                emitter.0.borrow().started,
                vec![WalletOperationKind::Sync]
            );
            let built = Rc::new(RefCell::new(false));
            let second_built = built.clone();
            let error = handle
                .start(WalletOperationKind::Setup, move || {
                    *second_built.borrow_mut() = true;
                    pending()
                })
                .await
                .expect_err("the overlapping operation should be rejected");

            assert!(!*built.borrow());
            assert!(error.to_string().contains("already running"));
        });
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn terminal_failure_preserves_its_error_chain() {
        run_actor_test(|operations, emitter| async move {
            let handle = operations.handle();
            handle
                .start(WalletOperationKind::Setup, || async {
                    Err(anyhow::anyhow!("storage unavailable")).context("Failed to open the wallet")
                })
                .await
                .expect("the operation should register");

            futures::future::poll_fn(|cx| {
                let completion = emitter.0.borrow();
                if !completion.finished.is_empty() {
                    return std::task::Poll::Ready(());
                }
                cx.waker().wake_by_ref();
                std::task::Poll::Pending
            })
            .await;

            assert_eq!(
                emitter.0.borrow().finished,
                vec![WalletOperationCompletion {
                    operation: WalletOperationKind::Setup,
                    outcome: WalletOperationOutcome::Failed {
                        error: "Failed to open the wallet: storage unavailable".to_owned(),
                    },
                }]
            );
        });
    }
}
