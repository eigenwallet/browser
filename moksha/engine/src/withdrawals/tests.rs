use super::*;
use futures::{executor::LocalPool, task::LocalSpawnExt};
use std::{
    cell::{Cell, RefCell},
    future::pending,
};

fn run_actor_test<F, Fut>(test: F)
where
    F: FnOnce(Withdrawals) -> Fut,
    Fut: Future<Output = ()>,
{
    let (withdrawals, actor) = build();
    let stopped = Rc::new(Cell::new(false));
    let recorded_stop = stopped.clone();
    let mut pool = LocalPool::new();
    pool.spawner()
        .spawn_local(async move {
            actor.await;
            recorded_stop.set(true);
        })
        .expect("the withdrawal actor should spawn");

    pool.run_until(test(withdrawals));
    pool.run_until_stalled();

    assert!(
        stopped.get(),
        "dropping the owner should stop the withdrawal actor"
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn withdrawals_with_different_ids_run_beside_each_other() {
    run_actor_test(|withdrawals| async move {
        let handle = withdrawals.handle();
        let built = Rc::new(Cell::new(0));

        for _ in 0..2 {
            let built = built.clone();
            handle
                .start(Uuid::new_v4(), move || {
                    built.set(built.get() + 1);
                    pending()
                })
                .await
                .expect("each withdrawal should start");
        }

        assert_eq!(built.get(), 2);
    });
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn a_running_id_is_refused_before_the_second_future_is_built() {
    run_actor_test(|withdrawals| async move {
        let handle = withdrawals.handle();
        let flow_id = Uuid::new_v4();
        handle
            .start(flow_id, pending)
            .await
            .expect("the first withdrawal should start");
        let built = Rc::new(Cell::new(false));
        let second_built = built.clone();
        let error = handle
            .start(flow_id, move || {
                second_built.set(true);
                pending()
            })
            .await
            .expect_err("the running id should be refused");

        assert!(!built.get());
        assert!(error.to_string().contains("already running"), "{error}");
    });
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn the_id_of_a_finished_withdrawal_can_start_again() {
    run_actor_test(|withdrawals| async move {
        let handle = withdrawals.handle();
        let flow_id = Uuid::new_v4();
        let (finish, finished) = oneshot::channel::<()>();
        let steps = Rc::new(RefCell::new(Vec::new()));
        let first_steps = steps.clone();
        handle
            .start(flow_id, move || async move {
                let _ = finished.await;
                first_steps.borrow_mut().push("first finished");
            })
            .await
            .expect("the first withdrawal should start");

        finish.send(()).expect("the first withdrawal should wait");
        while handle.start(flow_id, pending).await.is_err() {
            futures::future::poll_fn(|cx| {
                cx.waker().wake_by_ref();
                std::task::Poll::Ready(())
            })
            .await;
        }

        assert_eq!(*steps.borrow(), vec!["first finished"]);
    });
}
