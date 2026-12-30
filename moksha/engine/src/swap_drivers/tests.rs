use super::{build, DriverCancellation, DriverExit, DriverIdentity, SwapDrivers};
use anyhow::{Context, Result};
use futures::{channel::oneshot, executor::LocalPool, task::LocalSpawnExt, Future};
use moksha_protocol::{
    Emitter, EngineEvent, SwapDriverPhase, SwapDriverSnapshot, SwapDriverTransition,
    SwapDriverTransitionKind, SwapStartStep,
};
use std::{cell::RefCell, future::pending};
use std::{rc::Rc, time::Duration};
use uuid::Uuid;

#[derive(Clone, Default)]
struct RecordingEmitter {
    transitions: Rc<RefCell<Vec<SwapDriverTransition>>>,
    starts: Rc<RefCell<Vec<(String, String)>>>,
    snapshots: Rc<RefCell<Vec<(usize, Vec<SwapDriverSnapshot>)>>>,
}

impl Emitter for RecordingEmitter {
    fn emit(&self, event: EngineEvent) {
        if let EngineEvent::SwapDriverTransition(transition) = event {
            self.transitions.borrow_mut().push(transition);
            return;
        }

        if let EngineEvent::SwapDrivers(snapshot) = event {
            let before = self.transitions.borrow().len();
            self.snapshots.borrow_mut().push((before, snapshot));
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
            let outcome = actor.await;
            recorded_outcome.borrow_mut().replace(outcome);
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

async fn cancellation_driver<I>(
    _identity: I,
    mut cancellation: DriverCancellation,
) -> Result<DriverExit> {
    cancellation
        .signalled()
        .await
        .context("The cancellation sender disappeared")?;
    Ok(DriverExit::Cancelled)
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
            .cancel(first.swap_id, None, false)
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
            .cancel(driver.swap_id, None, false)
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
            *emitter.starts.borrow(),
            vec![(identity.flow_id.to_string(), identity.swap_id.to_string())]
        );
        let identity = DriverIdentity::from(identity);
        assert_eq!(
            *emitter.transitions.borrow(),
            vec![identity.transition(SwapDriverTransitionKind::Started)]
        );
        assert_eq!(
            handle.snapshot().await.expect("the snapshot should arrive"),
            vec![identity.snapshot(SwapDriverPhase::Initiating)]
        );
    });
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn an_announced_snapshot_comes_before_the_transitions_that_follow_it() {
    run_actor_test(|drivers, emitter| async move {
        let handle = drivers.handle();
        let driver = handle
            .resume(Uuid::new_v4(), cancellation_driver)
            .await
            .expect("the driver should register");
        let before = emitter.transitions.borrow().len();

        let (announced, cancelled) = futures::join!(
            handle.announce(),
            handle.cancel(driver.swap_id, None, false)
        );
        announced.expect("the snapshot should be emitted");
        cancelled.expect("the driver should accept cancellation");

        let snapshots = emitter.snapshots.borrow();
        assert_eq!(snapshots.len(), 1);
        assert_eq!(snapshots[0].0, before);
        assert_eq!(snapshots[0].1[0].phase, SwapDriverPhase::Running);
        assert!(emitter.transitions.borrow().len() > before);
    });
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn only_the_matching_wake_resumes_backoff_without_building_a_second_driver() {
    run_actor_test(|drivers, _emitter| async move {
        let handle = drivers.handle();
        let swap_id = Uuid::new_v4();
        let builds = Rc::new(RefCell::new(0_u8));
        let first_builds = builds.clone();
        let (waiting, wait_started) = oneshot::channel();
        let (running, woke) = oneshot::channel();
        let first = handle
            .resume(swap_id, move |_, cancellation| {
                *first_builds.borrow_mut() += 1;
                let (_, mut retry) = cancellation.into_parts();
                async move {
                    retry
                        .wait(Duration::from_secs(60), |id| {
                            waiting.send(id).expect("announce retry wait");
                        })
                        .await?;
                    running.send(()).unwrap();
                    pending().await
                }
            })
            .await
            .expect("the driver should register");
        let retry_id = wait_started.await.expect("the retry wait should start");

        assert_eq!(
            handle.snapshot().await.unwrap(),
            vec![first.snapshot(SwapDriverPhase::WaitingRetry)]
        );
        let second_builds = builds.clone();
        let error = handle
            .resume(swap_id, move |_, _| {
                *second_builds.borrow_mut() += 1;
                pending()
            })
            .await
            .expect_err("a delayed Play must leave the retry wait alone");
        assert!(error.to_string().contains("already has a driver"));
        assert_eq!(
            handle.snapshot().await.unwrap(),
            vec![first.snapshot(SwapDriverPhase::WaitingRetry)]
        );

        handle.wake_retry(swap_id, retry_id).await.unwrap();
        woke.await.unwrap();
        assert_eq!(
            handle.snapshot().await.unwrap(),
            vec![first.snapshot(SwapDriverPhase::Running)]
        );

        assert_eq!(*builds.borrow(), 1);
    });
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn a_cancel_after_the_driver_dropped_its_receiver_leaves_the_entry_live() {
    run_actor_test(|drivers, emitter| async move {
        let handle = drivers.handle();
        let (finish, finished) = oneshot::channel();
        let identity = handle
            .resume(Uuid::new_v4(), move |_, cancellation| async move {
                drop(cancellation);
                finished
                    .await
                    .context("The test completion signal vanished")?;
                Ok(DriverExit::Completed)
            })
            .await
            .expect("the driver should register");

        let first = handle
            .cancel(identity.swap_id, None, false)
            .await
            .expect_err("a driver without a receiver cannot accept a cancel");
        let second = handle
            .cancel(identity.swap_id, None, false)
            .await
            .expect_err("the entry should still hold its cancel sender");

        assert_eq!(second.to_string(), first.to_string());
        assert_eq!(
            handle.snapshot().await.expect("the snapshot should arrive"),
            vec![identity.snapshot(SwapDriverPhase::Running)]
        );
        assert_eq!(
            *emitter.transitions.borrow(),
            vec![identity.transition(SwapDriverTransitionKind::Started)]
        );

        finish.send(()).expect("the driver should be released");
    });
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn a_delayed_cancel_cannot_stop_a_replacement_driver() {
    run_actor_test(|drivers, emitter| async move {
        let handle = drivers.handle();
        let swap_id = Uuid::new_v4();
        let (finish, finished) = oneshot::channel();
        let first = handle
            .resume(swap_id, move |_, _| async move {
                finished.await?;
                Ok(DriverExit::Completed)
            })
            .await
            .unwrap();
        finish.send(()).unwrap();
        while !handle.snapshot().await.unwrap().is_empty() {}

        let next = handle.resume(swap_id, cancellation_driver).await.unwrap();
        assert_ne!(first.run_id, next.run_id);
        let error = handle
            .cancel(swap_id, Some(first.run_id), false)
            .await
            .unwrap_err();
        assert!(error.is::<super::StaleDriver>());
        assert_eq!(
            handle.snapshot().await.unwrap(),
            vec![next.snapshot(SwapDriverPhase::Running)]
        );
        assert_eq!(
            *emitter.transitions.borrow(),
            vec![
                first.transition(SwapDriverTransitionKind::Started),
                first.transition(SwapDriverTransitionKind::Completed),
                next.transition(SwapDriverTransitionKind::Started),
            ]
        );
        handle
            .cancel(swap_id, Some(next.run_id), false)
            .await
            .unwrap();
    });
}
