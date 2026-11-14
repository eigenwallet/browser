use super::*;
use futures::{executor::LocalPool, task::LocalSpawnExt};
use std::{
    cell::{Cell, RefCell},
    future::pending,
};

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
    let stopped = Rc::new(Cell::new(false));
    let recorded_stop = stopped.clone();
    let mut pool = LocalPool::new();
    pool.spawner()
        .spawn_local(async move {
            actor.await;
            recorded_stop.set(true);
        })
        .expect("the actor should spawn");

    pool.run_until(test(operations, emitter));
    pool.run_until_stalled();

    assert!(stopped.get(), "dropping the owner should stop the actor");
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn overlap_is_rejected_before_the_second_future_is_built() {
    run_actor_test(|operations, emitter| async move {
        let handle = operations.handle();
        handle
            .start(WalletOperationKind::Sync, || pending())
            .await
            .expect("the first operation should register");
        assert_eq!(emitter.0.borrow().started, vec![WalletOperationKind::Sync]);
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
