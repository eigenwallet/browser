use super::*;
use crate::swap_drivers::DriverExit;
use futures::channel::oneshot;
use futures::FutureExt;
use futures_timer::Delay;
use moksha_protocol::EngineEvent;
use std::cell::RefCell;
use std::collections::HashSet;
use std::rc::Rc;
use std::time::Duration;

#[wasm_bindgen_test::wasm_bindgen_test]
async fn one_refused_swap_does_not_stop_the_others() {
    let first = Uuid::new_v4();
    let refused = Uuid::new_v4();
    let last = Uuid::new_v4();
    let attempted = RefCell::new(Vec::new());
    let record = &attempted;

    let error = resume_each(
        vec![first, refused, last],
        HashSet::new(),
        |swap_id| async move {
            record.borrow_mut().push(swap_id);
            anyhow::ensure!(
                swap_id != refused,
                "Swap {swap_id} already has a driver and is not waiting to retry"
            );
            Ok(())
        },
    )
    .await
    .expect_err("the refused swap should be reported");

    assert_eq!(*attempted.borrow(), vec![first, refused, last]);
    let reported = crate::channel::error_chain(&error);
    assert!(
        reported.contains(&refused.to_string()),
        "the report must name the refused swap: {reported}"
    );
    assert!(
        !reported.contains(&last.to_string()),
        "the swap behind it was resumed, so it is not a failure: {reported}"
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_swap_that_already_has_a_driver_is_left_alone() {
    let live_swap = Uuid::new_v4();
    let stored = Uuid::new_v4();
    let attempted = RefCell::new(Vec::new());
    let record = &attempted;

    resume_each(
        vec![live_swap, stored],
        HashSet::from([live_swap.to_string()]),
        |swap_id| async move {
            record.borrow_mut().push(swap_id);
            Ok(())
        },
    )
    .await
    .expect("resuming the stored swap should succeed");

    assert_eq!(*attempted.borrow(), vec![stored]);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn every_refusal_is_reported_together() {
    let first = Uuid::new_v4();
    let second = Uuid::new_v4();

    let error = resume_each(vec![first, second], HashSet::new(), |swap_id| async move {
        anyhow::bail!("A wallet replacement is in progress, so swap {swap_id} cannot start")
    })
    .await
    .expect_err("both swaps should be reported");

    let reported = crate::channel::error_chain(&error);
    assert!(reported.contains("2 swap(s)"), "{reported}");
    assert!(reported.contains(&first.to_string()), "{reported}");
    assert!(reported.contains(&second.to_string()), "{reported}");
}

const CANCELLATION_BUDGET: Duration = Duration::from_secs(2);

struct SilentEmitter;

impl Emitter for SilentEmitter {
    fn emit(&self, _event: EngineEvent) {}
}

async fn stoppable_driver(handle: &SwapDriverHandle, swap_id: Uuid) -> oneshot::Receiver<()> {
    let (stopped, signalled) = oneshot::channel();
    handle
        .resume(swap_id, move |_, mut cancellation| async move {
            cancellation
                .signalled()
                .await
                .context("The cancellation sender disappeared")?;
            let _ = stopped.send(());
            Ok(DriverExit::Cancelled)
        })
        .await
        .expect("the driver should register");

    signalled
}

async fn was_cancelled(signalled: oneshot::Receiver<()>) -> bool {
    let signalled = signalled.fuse();
    let budget = Delay::new(CANCELLATION_BUDGET).fuse();
    futures::pin_mut!(signalled, budget);

    futures::select! {
        seen = signalled => seen.is_ok(),
        _ = budget => false,
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_swap_stops_even_when_its_preference_cannot_be_written() {
    let drivers = crate::swap_drivers::start(SilentEmitter);
    let handle = drivers.handle();
    let swap_id = Uuid::new_v4();
    let signalled = stoppable_driver(&handle, swap_id).await;

    let error = cancel_swap(
        &handle,
        &swap_id.to_string(),
        None,
        true,
        false,
        |_, _| async { anyhow::bail!("Extension storage write failed") },
    )
    .await
    .expect_err("the preference write should fail");

    assert!(
        was_cancelled(signalled).await,
        "a document that cannot be written must not keep the swap running"
    );
    assert!(
        crate::channel::error_chain(&error).contains("Extension storage write failed"),
        "the write failure must still be reported: {error:#}"
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn stopping_a_swap_records_that_it_must_not_resume() {
    let drivers = crate::swap_drivers::start(SilentEmitter);
    let handle = drivers.handle();
    let swap_id = Uuid::new_v4();
    let signalled = stoppable_driver(&handle, swap_id).await;
    let written = Rc::new(RefCell::new(Vec::new()));
    let recorder = written.clone();

    cancel_swap(
        &handle,
        &swap_id.to_string(),
        None,
        true,
        false,
        move |id, resume| {
            recorder.borrow_mut().push((id, resume));
            async { Ok(()) }
        },
    )
    .await
    .expect("the cancellation should succeed");

    assert!(was_cancelled(signalled).await);
    assert_eq!(*written.borrow(), vec![(swap_id, false)]);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_swap_kept_for_startup_resume_writes_no_preference() {
    let drivers = crate::swap_drivers::start(SilentEmitter);
    let handle = drivers.handle();
    let swap_id = Uuid::new_v4();
    let signalled = stoppable_driver(&handle, swap_id).await;

    cancel_swap(
        &handle,
        &swap_id.to_string(),
        None,
        false,
        false,
        |_, _| async { panic!("a swap that keeps auto-resume must write nothing") },
    )
    .await
    .expect("the cancellation should succeed");

    assert!(was_cancelled(signalled).await);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_swap_with_no_driver_still_records_the_preference() {
    let drivers = crate::swap_drivers::start(SilentEmitter);
    let handle = drivers.handle();
    let swap_id = Uuid::new_v4();
    let written = Rc::new(RefCell::new(Vec::new()));
    let recorder = written.clone();

    let error = cancel_swap(
        &handle,
        &swap_id.to_string(),
        None,
        true,
        false,
        move |id, resume| {
            recorder.borrow_mut().push((id, resume));
            async { Ok(()) }
        },
    )
    .await
    .expect_err("there is no driver to cancel");

    assert!(
        crate::channel::error_chain(&error).contains("no running driver"),
        "the missing driver is what failed: {error:#}"
    );
    assert_eq!(*written.borrow(), vec![(swap_id, false)]);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_cancel_of_the_swap_start_leaves_a_running_swap_alone() {
    let drivers = crate::swap_drivers::start(SilentEmitter);
    let handle = drivers.handle();
    let (stopped, signalled) = oneshot::channel();
    let start = handle
        .start(move |_, mut cancellation| async move {
            cancellation
                .signalled()
                .await
                .context("The cancellation sender disappeared")?;
            let _ = stopped.send(());
            Ok(DriverExit::Cancelled)
        })
        .await
        .expect("the driver should register");
    handle
        .finish_initiation(start.swap_id)
        .await
        .expect("the swap should begin to run");
    let name = start.swap_id.to_string();
    let written = Rc::new(RefCell::new(Vec::new()));

    let recorder = written.clone();
    let error = cancel_swap(&handle, &name, None, true, true, move |id, resume| {
        recorder.borrow_mut().push((id, resume));
        async { Ok(()) }
    })
    .await
    .expect_err("the swap already runs");

    assert!(error.is::<crate::swap_drivers::SwapStarted>());
    assert!(written.borrow().is_empty());

    let recorder = written.clone();
    cancel_swap(&handle, &name, None, true, false, move |id, resume| {
        recorder.borrow_mut().push((id, resume));
        async { Ok(()) }
    })
    .await
    .expect("a suspend stops the running swap");

    assert!(was_cancelled(signalled).await);
    assert_eq!(*written.borrow(), vec![(start.swap_id, false)]);

    let recorder = written.clone();
    cancel_swap(&handle, &name, None, true, true, move |id, resume| {
        recorder.borrow_mut().push((id, resume));
        async { Ok(()) }
    })
    .await
    .expect_err("no swap start is left to cancel");

    assert_eq!(*written.borrow(), vec![(start.swap_id, false)]);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_failed_cancellation_and_a_failed_write_are_both_reported() {
    let drivers = crate::swap_drivers::start(SilentEmitter);
    let handle = drivers.handle();
    let swap_id = Uuid::new_v4();

    let error = cancel_swap(
        &handle,
        &swap_id.to_string(),
        None,
        true,
        false,
        |_, _| async { anyhow::bail!("Extension storage write failed") },
    )
    .await
    .expect_err("neither step can succeed");

    let reported = crate::channel::error_chain(&error);
    assert!(reported.contains("no running driver"), "{reported}");
    assert!(
        reported.contains("Extension storage write failed"),
        "{reported}"
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_stale_suspend_cannot_change_auto_resume() {
    let drivers = crate::swap_drivers::start(SilentEmitter);
    let handle = drivers.handle();
    let swap_id = Uuid::new_v4();
    let stale = Uuid::new_v4().to_string();
    for live in [false, true] {
        let signalled = if live {
            Some(stoppable_driver(&handle, swap_id).await)
        } else {
            None
        };
        let error = cancel_swap(
            &handle,
            &swap_id.to_string(),
            Some(&stale),
            true,
            false,
            |_, _| async { panic!("a stale confirmation must not change auto-resume") },
        )
        .await
        .unwrap_err();
        assert!(error.is::<crate::swap_drivers::StaleDriver>());
        if let Some(signalled) = signalled {
            let driver = handle.snapshot().await.unwrap().pop().unwrap();
            cancel_swap(
                &handle,
                &swap_id.to_string(),
                Some(&driver.run_id),
                false,
                false,
                |_, _| async { panic!("keeping auto-resume must write nothing") },
            )
            .await
            .unwrap();
            assert!(was_cancelled(signalled).await);
        }
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_refused_resume_keeps_the_preference_of_a_stopping_swap() {
    let drivers = crate::swap_drivers::start(SilentEmitter);
    let handle = drivers.handle();
    let swap_id = Uuid::new_v4();
    let (release, held) = oneshot::channel();
    let driver = handle
        .resume(swap_id, move |_, mut cancellation| async move {
            cancellation
                .signalled()
                .await
                .context("lost cancellation")?;
            held.await?;
            Ok(DriverExit::Cancelled)
        })
        .await
        .unwrap();

    let writes = RefCell::new(Vec::new());
    let record = |id, enabled| {
        writes.borrow_mut().push((id, enabled));
        async { Ok(()) }
    };
    cancel_swap(
        &handle,
        &swap_id.to_string(),
        Some(&driver.run_id.to_string()),
        true,
        false,
        record,
    )
    .await
    .unwrap();
    let resume = async {
        handle
            .resume(swap_id, |_, _| std::future::pending())
            .await
            .map(|_| ())
    };
    let error = resume_explicitly(swap_id, resume, record)
        .await
        .unwrap_err();
    assert!(error.to_string().contains("already has a driver"));
    release.send(()).unwrap();
    assert_eq!(*writes.borrow(), vec![(swap_id, false)]);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_delayed_resume_needs_an_open_wallet_before_registration() {
    let drivers = crate::swap_drivers::start(SilentEmitter);
    let handle = drivers.handle();
    let swap_id = Uuid::new_v4();
    handle
        .resume(swap_id, |_, _| async { Ok(DriverExit::Completed) })
        .await
        .unwrap();
    while !handle.snapshot().await.unwrap().is_empty() {}

    let resume = resume_swap_driver(
        &handle,
        swap_id,
        Vec::new(),
        crate::channel::WorkerEmitter,
        ResumeSource::Manual,
    );
    let error = resume_explicitly(swap_id, resume, |_, _| async {
        panic!("a refused resume must not enable auto-resume")
    })
    .await
    .unwrap_err();
    assert_eq!(error.to_string(), crate::open_wallet::NO_WALLET);
    assert!(handle.snapshot().await.unwrap().is_empty());
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn an_accepted_resume_reports_a_failed_preference_write() {
    let drivers = crate::swap_drivers::start(SilentEmitter);
    let handle = drivers.handle();
    let swap_id = Uuid::new_v4();
    let resume = async {
        handle
            .resume(swap_id, |_, _| std::future::pending())
            .await
            .map(|_| ())
    };
    let error = resume_explicitly(swap_id, resume, |id, enabled| async move {
        assert_eq!(id, swap_id);
        assert!(enabled);
        anyhow::bail!("preference write failed")
    })
    .await
    .unwrap_err();
    let message = crate::channel::error_chain(&error);
    assert!(message.contains("Resume was accepted"));
    assert!(message.contains("preference write failed"));
    assert_eq!(handle.snapshot().await.unwrap().len(), 1);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_manual_wake_only_applies_to_the_displayed_retry_wait() {
    let drivers = crate::swap_drivers::start(SilentEmitter);
    let handle = drivers.handle();
    let swap_id = Uuid::new_v4();
    let writes = RefCell::new(Vec::new());
    let record = |id, enabled| {
        writes.borrow_mut().push((id, enabled));
        async { Ok(()) }
    };
    let wake = |retry_id| resume_explicitly(swap_id, handle.wake_retry(swap_id, retry_id), record);
    let play = || {
        let resume = async {
            handle
                .resume(swap_id, |_, _| std::future::pending())
                .await
                .map(|_| ())
        };
        resume_explicitly(swap_id, resume, record)
    };

    let mut stale = Uuid::new_v4();
    for _ in 0..2 {
        assert!(wake(stale).await.is_err());
        assert!(handle.snapshot().await.unwrap().is_empty());
        let (first, waiting) = oneshot::channel();
        let (second, waiting_again) = oneshot::channel();
        let (done, finished) = oneshot::channel();
        handle
            .resume(swap_id, move |_, cancellation| async move {
                let (_, mut retry) = cancellation.into_parts();
                for announce in [first, second] {
                    retry
                        .wait(Duration::from_secs(60), |id| announce.send(id).unwrap())
                        .await?;
                }
                done.send(()).unwrap();
                Ok(DriverExit::Completed)
            })
            .await
            .unwrap();

        for wait in [waiting, waiting_again] {
            let current = wait.await.unwrap();
            assert_ne!(current, stale);
            let error = wake(stale).await.unwrap_err();
            assert!(error.to_string().contains("retry wait has ended"));
            assert!(writes.borrow().is_empty());
            let (delayed, first, duplicate) = futures::join!(play(), wake(current), wake(current));
            assert!(delayed
                .unwrap_err()
                .to_string()
                .contains("already has a driver"));
            first.unwrap();
            assert!(duplicate.is_err());
            assert_eq!(writes.take(), vec![(swap_id, true)]);
            stale = current;
        }
        finished.await.unwrap();
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn startup_skips_a_swap_while_suspend_records_its_opt_out() {
    moksha_test_storage::install();
    let document = moksha_store::document::Document::open(
        &format!("startup-{}", Uuid::new_v4()),
        automerge::ActorId::from([9_u8; 16]),
        || Ok(()),
    )
    .await
    .unwrap();
    let db = moksha_swap_db::AutomergeDatabase::new(document.clone()).unwrap();
    let drivers = crate::swap_drivers::start(SilentEmitter);
    let handle = drivers.handle();
    let id = Uuid::new_v4();
    let other = Uuid::new_v4();
    let stopped = stoppable_driver(&handle, id).await;
    let (writing, started) = oneshot::channel();
    let (finish, held) = oneshot::channel();
    let name = id.to_string();
    let suspend = cancel_swap(
        &handle,
        &name,
        None,
        true,
        false,
        |swap_id, enabled| async move {
            writing.send(()).unwrap();
            held.await.unwrap();
            db.set_auto_resume(swap_id, enabled).await?;
            Ok(())
        },
    );
    let startup = || async {
        let admitted = RefCell::new(Vec::new());
        let seen = &admitted;
        let pending = &handle.pending_opt_outs;
        let doc = &document;
        let result = resume_each(vec![id, other], HashSet::new(), |swap_id| async move {
            ResumeSource::Startup(pending.clone()).check_preference(doc, swap_id)?;
            seen.borrow_mut().push(swap_id);
            Ok(())
        })
        .await;
        assert_eq!(admitted.into_inner(), vec![other]);
        result
    };
    futures::pin_mut!(suspend);
    assert!(futures::poll!(suspend.as_mut()).is_pending());
    stopped.await.unwrap();
    while !handle.snapshot().await.unwrap().is_empty() {}
    assert!(startup()
        .await
        .unwrap_err()
        .to_string()
        .contains("Suspend is still in progress"));

    let during = async {
        started.await.unwrap();
        assert!(moksha_swap_db::auto_resume_enabled(&document, id).unwrap());
        assert!(startup().await.is_err());
        finish.send(()).unwrap();
    };
    let (result, ()) = futures::join!(suspend, during);
    result.unwrap();
    assert!(!handle.pending_opt_outs.contains(id));
    startup().await.unwrap();
    ResumeSource::Manual
        .check_preference(&document, id)
        .unwrap();
}
