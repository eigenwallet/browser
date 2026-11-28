use super::*;
use crate::swap_drivers::DriverExit;
use futures::channel::oneshot;
use futures::FutureExt;
use moksha_protocol::EngineEvent;
use std::cell::RefCell;
use std::collections::HashSet;
use std::time::Duration;

#[wasm_bindgen_test::wasm_bindgen_test]
async fn one_refused_swap_does_not_stop_the_others() {
    let first = uuid::Uuid::new_v4();
    let refused = uuid::Uuid::new_v4();
    let last = uuid::Uuid::new_v4();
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
    let live_swap = uuid::Uuid::new_v4();
    let stored = uuid::Uuid::new_v4();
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
    let first = uuid::Uuid::new_v4();
    let second = uuid::Uuid::new_v4();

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

async fn stoppable_driver(
    handle: &crate::swap_drivers::SwapDriverHandle,
    swap_id: uuid::Uuid,
) -> oneshot::Receiver<()> {
    let (stopped, signalled) = oneshot::channel();
    handle
        .resume(swap_id, move |_identity, mut cancellation| async move {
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
    let budget = futures_timer::Delay::new(CANCELLATION_BUDGET).fuse();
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
    let swap_id = uuid::Uuid::new_v4();
    let signalled = stoppable_driver(&handle, swap_id).await;

    let error = cancel_swap(&handle, &swap_id.to_string(), true, |_, _| async {
        anyhow::bail!("This Automerge document handle is poisoned")
    })
    .await
    .expect_err("the preference write should fail");

    assert!(
        was_cancelled(signalled).await,
        "a document that cannot be written must not keep the swap running"
    );
    assert!(
        crate::channel::error_chain(&error).contains("poisoned"),
        "the write failure must still be reported: {error:#}"
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn stopping_a_swap_records_that_it_must_not_resume() {
    let drivers = crate::swap_drivers::start(SilentEmitter);
    let handle = drivers.handle();
    let swap_id = uuid::Uuid::new_v4();
    let signalled = stoppable_driver(&handle, swap_id).await;
    let written = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
    let recorder = written.clone();

    cancel_swap(&handle, &swap_id.to_string(), true, move |id, resume| {
        recorder.borrow_mut().push((id, resume));
        async { Ok(()) }
    })
    .await
    .expect("the cancellation should succeed");

    assert!(was_cancelled(signalled).await);
    assert_eq!(*written.borrow(), vec![(swap_id, false)]);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_swap_kept_for_startup_resume_writes_no_preference() {
    let drivers = crate::swap_drivers::start(SilentEmitter);
    let handle = drivers.handle();
    let swap_id = uuid::Uuid::new_v4();
    let signalled = stoppable_driver(&handle, swap_id).await;

    cancel_swap(&handle, &swap_id.to_string(), false, |_, _| async {
        panic!("a swap that keeps auto-resume must write nothing")
    })
    .await
    .expect("the cancellation should succeed");

    assert!(was_cancelled(signalled).await);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_swap_with_no_driver_still_records_the_preference() {
    let drivers = crate::swap_drivers::start(SilentEmitter);
    let handle = drivers.handle();
    let swap_id = uuid::Uuid::new_v4();
    let written = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
    let recorder = written.clone();

    let error = cancel_swap(&handle, &swap_id.to_string(), true, move |id, resume| {
        recorder.borrow_mut().push((id, resume));
        async { Ok(()) }
    })
    .await
    .expect_err("there is no driver to cancel");

    assert!(
        crate::channel::error_chain(&error).contains("no running driver"),
        "the missing driver is what failed: {error:#}"
    );
    assert_eq!(*written.borrow(), vec![(swap_id, false)]);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_failed_cancellation_and_a_failed_write_are_both_reported() {
    let drivers = crate::swap_drivers::start(SilentEmitter);
    let handle = drivers.handle();
    let swap_id = uuid::Uuid::new_v4();

    let error = cancel_swap(&handle, &swap_id.to_string(), true, |_, _| async {
        anyhow::bail!("This Automerge document handle is poisoned")
    })
    .await
    .expect_err("neither step can succeed");

    let reported = crate::channel::error_chain(&error);
    assert!(reported.contains("no running driver"), "{reported}");
    assert!(reported.contains("poisoned"), "{reported}");
}
