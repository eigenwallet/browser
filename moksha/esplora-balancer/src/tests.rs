use super::*;
use std::cell::RefCell;

fn balancer() -> Balancer {
    Balancer::new(["http://a.invalid", "http://b.invalid", "http://c.invalid"].map(String::from))
        .expect("three syntactically fine URLs")
}

fn unreachable_backend() -> EsploraError {
    EsploraError::Transport {
        operation: "a test",
        message: "connection refused".into(),
    }
}

fn counting<'a, T>(
    calls: &'a Cell<usize>,
    outcome: impl Fn(usize) -> Result<T, EsploraError> + 'a,
) -> impl Fn(Client) -> std::future::Ready<Result<T, EsploraError>> + 'a {
    move |_client| {
        calls.set(calls.get() + 1);
        std::future::ready(outcome(calls.get()))
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_failure_costs_its_backend_the_starting_position() {
    let balancer = balancer();
    let first = Cell::new(0);

    let _ = balancer
        .call(
            "a test",
            REQUEST,
            counting(&first, |attempt| match attempt {
                1 => Err(unreachable_backend()),
                _ => Ok(()),
            }),
        )
        .await;

    let served = RefCell::new(Vec::new());
    let result = balancer
        .call("a test", REQUEST, |client| {
            served.borrow_mut().push(client.url().to_string());
            std::future::ready(Ok::<(), EsploraError>(()))
        })
        .await;

    assert!(result.is_ok());
    assert_eq!(
        served.borrow().as_slice(),
        ["http://b.invalid".to_string()],
        "the second call should start at the backend that answered, not the dead one",
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_broadcast_that_stalled_is_reported_as_ambiguous() {
    let result = balancer()
        .call("a test", Duration::from_millis(10), |_client| async {
            futures_timer::Delay::new(Duration::from_secs(30)).await;
            Ok::<(), EsploraError>(())
        })
        .await;

    let Err(error) = result else {
        panic!("nothing answered, so this cannot be a success");
    };

    assert!(error.any_attempt_timed_out());
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_broadcast_lost_on_the_way_is_still_ambiguous() {
    let bad_gateway = || EsploraError::Http {
        operation: "a test",
        status: 502,
        message: "bad gateway".into(),
    };

    for (case, failure) in [
        ("transport", unreachable_backend as fn() -> EsploraError),
        ("bad gateway", bad_gateway),
    ] {
        let result = balancer()
            .call("a test", REQUEST, |_client| {
                std::future::ready(Err::<(), _>(failure()))
            })
            .await;

        let Err(error) = result else {
            panic!("{case}: nothing answered");
        };

        assert!(
            error.any_attempt_timed_out(),
            "{case}: this failure cannot prove the node never saw the request",
        );
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_quorum_returns_as_soon_as_enough_agree() {
    let calls = Cell::new(0);

    let result = balancer()
        .quorum(
            "a test",
            REQUEST,
            2,
            counting(&calls, Ok::<usize, EsploraError>),
        )
        .await;

    let answers = result.expect("two of three answered");

    assert_eq!(answers.len(), 2);
}
