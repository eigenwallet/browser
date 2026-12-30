use super::*;
use bdk_wallet::bitcoin::{blockdata::constants::genesis_block, hashes::Hash, Network};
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

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_wrong_chain_does_not_stop_failover_or_become_preferred() {
    let balancer = balancer();
    let attempts = Cell::new(0);
    balancer
        .call("a chain scan", FULL_SCAN, |_| {
            attempts.set(attempts.get() + 1);
            let result: anyhow::Result<()> = match attempts.get() {
                1 => Err(unreachable_backend().into()),
                2 => Err(EsploraError::WrongChain {
                    expected: genesis_block(Network::Regtest).block_hash(),
                    served: genesis_block(Network::Testnet).block_hash(),
                }
                .into()),
                _ => Ok(()),
            };
            std::future::ready(result)
        })
        .await
        .unwrap();
    assert_eq!(attempts.get(), 3);
    assert_eq!(balancer.preferred.get(), 2);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn scans_require_the_wallet_genesis_before_contacting_a_server() {
    let balancer = balancer();
    let sync = balancer
        .sync(|| Ok(SyncRequest::<()>::builder_at(0).build()), 1)
        .await;
    let full = balancer
        .full_scan(|| Ok(FullScanRequest::<()>::builder_at(0).build()), 1, 1)
        .await;
    for error in [sync.err().unwrap(), full.err().unwrap()] {
        assert!(matches!(error, Error::Answered(_)));
        assert!(error.to_string().contains("genesis block"));
    }
}

#[wasm_bindgen::prelude::wasm_bindgen(inline_js = r#"
let previousFetch;
let probes;
export function serveChains(expected, other) {
    previousFetch = globalThis.fetch;
    probes = [];
    globalThis.fetch = async request => {
        const { hostname, pathname } = new URL(request.url);
        if (pathname.startsWith("/tx/") && pathname.endsWith("/raw")) {
            probes.push(hostname + "/raw");
            const status = hostname === "limited.invalid" ? 429 : 404;
            const response = new Response("", { status });
            return Object.defineProperty(response, "url", { value: request.url });
        }
        if (pathname === "/tx" && request.method === "POST") {
            probes.push(hostname + pathname);
            await new Promise(resolve => setTimeout(resolve, 100));
            const response = new Response("0".repeat(64));
            return Object.defineProperty(response, "url", { value: request.url });
        }
        if (pathname === "/fee-estimates") {
            probes.push(hostname + pathname);
            const status = hostname === "unavailable.invalid" ? 503 : 200;
            const response = new Response('{"1":2}', { status });
            return Object.defineProperty(response, "url", { value: request.url });
        }
        if (pathname !== "/block-height/0") throw Error("unexpected request");
        probes.push(hostname);
        const switched = hostname === "switch.invalid"
            && probes.filter(probe => probe === hostname).length === 2;
        const wrong = hostname === "wrong.invalid" || hostname === "wrong2.invalid";
        const status = hostname === "flaky.invalid" && probes.length === 1 ? 503 : 200;
        const response = new Response(switched || wrong ? other : expected, { status });
        return Object.defineProperty(response, "url", { value: request.url });
    };
}
export function finishProbes() {
    globalThis.fetch = previousFetch;
    return probes.join(",");
}
"#)]
extern "C" {
    fn serveChains(expected: &str, other: &str);
    fn finishProbes() -> String;
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn each_scan_checks_the_current_chain_even_at_the_same_url() {
    use bdk_wallet::chain::{BlockId, CheckPoint};

    let balancer = Balancer::new(["https://switch.invalid".to_owned()]).unwrap();
    let client = &balancer.backends[0].client;
    let expected = genesis_block(Network::Regtest).block_hash();
    let other = genesis_block(Network::Testnet).block_hash();
    let tip = CheckPoint::new(BlockId {
        height: 0,
        hash: expected,
    });

    serveChains(&expected.to_string(), &other.to_string());
    let setup = balancer.check_genesis(expected).await;
    let switched = client.check_scan_chain(Some(tip.clone())).await;
    let corrected = client.check_scan_chain(Some(tip)).await;
    let probes = finishProbes();
    assert_eq!(probes, "switch.invalid,switch.invalid,switch.invalid");

    setup.unwrap();
    assert!(matches!(
        switched.unwrap_err().downcast_ref::<EsploraError>(),
        Some(EsploraError::WrongChain { served, .. }) if *served == other
    ));
    corrected.unwrap();
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn setup_prefers_the_first_server_on_the_wallet_chain() {
    let expected = genesis_block(Network::Regtest).block_hash();
    let other = genesis_block(Network::Testnet).block_hash();
    let balancer = Balancer::new([
        "https://wrong.invalid".into(),
        "https://right.invalid".into(),
    ])
    .unwrap();
    serveChains(&expected.to_string(), &other.to_string());
    let first = balancer.check_genesis(expected).await;
    let second = balancer.check_genesis(expected).await;
    let probes = finishProbes();
    assert_eq!(probes, "wrong.invalid,right.invalid");
    assert_eq!(balancer.preferred.get(), 1);
    first.unwrap();
    second.unwrap();
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn setup_rejects_every_server_on_the_wrong_chain() {
    let expected = genesis_block(Network::Regtest).block_hash();
    let other = genesis_block(Network::Testnet).block_hash();
    let balancer = Balancer::new(["https://a.invalid".into(), "https://b.invalid".into()]).unwrap();
    serveChains(&other.to_string(), &other.to_string());
    let result = balancer.check_genesis(expected).await;
    let probes = finishProbes();
    assert_eq!(probes, "a.invalid,b.invalid");
    let Err(Error::Exhausted { attempts, .. }) = result else {
        panic!("no server serves the wallet chain");
    };
    assert_eq!(attempts.len(), 2);
    for attempt in attempts {
        assert!(matches!(
            attempt.error.downcast_ref::<EsploraError>(),
            Some(EsploraError::WrongChain { expected: want, served }) if *want == expected && *served == other
        ));
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_server_that_returns_to_the_wallet_chain_is_used_again() {
    use bdk_wallet::chain::{BlockId, CheckPoint};

    let expected = genesis_block(Network::Regtest).block_hash();
    let other = genesis_block(Network::Testnet).block_hash();
    let balancer = Balancer::new(["https://switch.invalid".to_owned()]).unwrap();
    let tip = CheckPoint::new(BlockId {
        height: 0,
        hash: expected,
    });

    serveChains(&expected.to_string(), &other.to_string());
    let setup = balancer.check_genesis(expected).await;
    let client = &balancer.backends[0].client;
    let switched = client.check_scan_chain(Some(tip)).await;
    let in_flight = client.verify_after_request(Some(expected)).await;
    let _ = balancer.raw_transaction(Txid::all_zeros()).await;
    let probes = finishProbes();

    setup.unwrap();
    switched.unwrap_err();
    in_flight.unwrap_err();
    assert_eq!(
        probes,
        "switch.invalid,switch.invalid,switch.invalid,switch.invalid/raw"
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_scan_does_not_discard_an_accepted_broadcast() {
    use bdk_wallet::bitcoin::{absolute::LockTime, transaction::Version, Transaction};
    use bdk_wallet::chain::{BlockId, CheckPoint};

    let expected = genesis_block(Network::Regtest).block_hash();
    let other = genesis_block(Network::Testnet).block_hash();
    let balancer = Balancer::new(["https://switch.invalid".to_owned()]).unwrap();
    let tip = CheckPoint::new(BlockId {
        height: 0,
        hash: expected,
    });
    let transaction = Transaction {
        version: Version::TWO,
        lock_time: LockTime::ZERO,
        input: vec![],
        output: vec![],
    };

    serveChains(&expected.to_string(), &other.to_string());
    let setup = balancer.check_genesis(expected).await;
    let (broadcast, scan) = futures::join!(
        balancer.broadcast(&transaction),
        balancer.backends[0].client.check_scan_chain(Some(tip)),
    );
    finishProbes();

    setup.unwrap();
    scan.unwrap_err();
    broadcast.unwrap();
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_rate_limit_does_not_send_a_transaction_lookup_to_the_wrong_chain() {
    let expected = genesis_block(Network::Bitcoin).block_hash();
    let other = genesis_block(Network::Testnet).block_hash();
    let balancer = Balancer::new([
        "https://wrong.invalid".into(),
        "https://limited.invalid".into(),
    ])
    .unwrap();
    serveChains(&expected.to_string(), &other.to_string());
    let setup = balancer.check_genesis(expected).await;
    let result = balancer.raw_transaction(Txid::all_zeros()).await;
    let probes = finishProbes();

    setup.unwrap();
    assert_eq!(
        probes,
        "wrong.invalid,limited.invalid,limited.invalid/raw,wrong.invalid"
    );
    let Err(Error::Exhausted { attempts, .. }) = result else {
        panic!("only the rate-limited server serves the wallet chain");
    };
    assert_eq!(attempts.len(), 2);
    assert!(matches!(
        attempts[0].error.downcast_ref::<EsploraError>(),
        Some(EsploraError::Http { status: 429, .. })
    ));
    assert!(matches!(
        attempts[1].error.downcast_ref::<EsploraError>(),
        Some(EsploraError::WrongChain { served, .. }) if *served == other
    ));
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn two_wrong_chains_cannot_confirm_a_transaction_is_missing() {
    let expected = genesis_block(Network::Bitcoin).block_hash();
    let other = genesis_block(Network::Testnet).block_hash();
    let balancer = Balancer::new([
        "https://right.invalid".into(),
        "https://wrong.invalid".into(),
        "https://wrong2.invalid".into(),
    ])
    .unwrap();
    serveChains(&expected.to_string(), &other.to_string());
    let setup = balancer.check_genesis(expected).await;
    let result = balancer.raw_transaction_quorum(Txid::all_zeros(), 2).await;
    let probes = finishProbes();

    setup.unwrap();
    let Err(Error::Exhausted { attempts, .. }) = result else {
        panic!("only one server can answer on the wallet chain");
    };
    assert_eq!(attempts.len(), 2);
    for attempt in attempts {
        assert!(matches!(
            attempt.error.downcast_ref::<EsploraError>(),
            Some(EsploraError::WrongChain { served, .. }) if *served == other
        ));
    }
    assert!(probes.contains("right.invalid/raw"));
    assert_eq!(probes.matches("/raw").count(), 1);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_failed_genesis_read_is_retried_on_the_next_call() {
    let expected = genesis_block(Network::Bitcoin).block_hash();
    let balancer = Balancer::new(["https://flaky.invalid".into()]).unwrap();
    serveChains(&expected.to_string(), &expected.to_string());
    let setup = balancer.check_genesis(expected).await;
    let result = balancer.raw_transaction(Txid::all_zeros()).await;
    let probes = finishProbes();

    let Err(Error::Exhausted { attempts, .. }) = setup else {
        panic!("the first genesis request failed");
    };
    assert!(matches!(
        attempts[0].error.downcast_ref::<EsploraError>(),
        Some(EsploraError::Http { status: 503, .. })
    ));
    assert!(result.unwrap().is_none());
    assert_eq!(probes, "flaky.invalid,flaky.invalid,flaky.invalid/raw");
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn setup_and_a_quorum_share_one_genesis_read() {
    let expected = genesis_block(Network::Bitcoin).block_hash();
    let balancer = Balancer::new(["https://right.invalid".into()]).unwrap();
    serveChains(&expected.to_string(), &expected.to_string());
    let (setup, result) = futures::join!(
        balancer.check_genesis(expected),
        balancer.raw_transaction_quorum(Txid::all_zeros(), 1)
    );
    let probes = finishProbes();

    setup.unwrap();
    assert!(result.unwrap().is_none());
    assert_eq!(probes, "right.invalid,right.invalid/raw");
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_late_answer_does_not_undo_failover() {
    let expected = genesis_block(Network::Regtest).block_hash();
    let other = genesis_block(Network::Testnet).block_hash();
    for refusal in [false, true] {
        let balancer = Balancer::new([
            "https://wrong.invalid".into(),
            "https://right.invalid".into(),
        ])
        .unwrap();
        serveChains(&expected.to_string(), &other.to_string());
        let late = balancer
            .call("a read", REQUEST, |client| {
                let balancer = &balancer;
                async move {
                    balancer.check_genesis(expected).await.unwrap();
                    anyhow::ensure!(!refusal, "refused");
                    Ok::<_, anyhow::Error>(client.url().to_string())
                }
            })
            .await;
        let probes = finishProbes();
        if refusal {
            assert!(matches!(late, Err(Error::Answered(_))));
        } else {
            assert_eq!(late.unwrap(), "https://right.invalid");
        }
        assert_eq!(balancer.preferred.get(), 1);
        assert_eq!(probes, "wrong.invalid,right.invalid");
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn fee_estimates_only_share_a_fetch_on_the_wallet_chain() {
    let expected = genesis_block(Network::Regtest).block_hash();
    let other = genesis_block(Network::Testnet).block_hash();
    let balancer = Balancer::new(["https://right.invalid".into()]).unwrap();
    serveChains(&expected.to_string(), &other.to_string());
    let (one, two) = futures::join!(
        balancer.fee_estimates(expected),
        balancer.fee_estimates(expected)
    );
    let mismatch = balancer.fee_estimates(other).await;
    let probes = finishProbes();

    assert_eq!(one.unwrap().get(&1), Some(&2.0));
    assert_eq!(two.unwrap().get(&1), Some(&2.0));
    assert!(matches!(mismatch, Err(Error::Exhausted { .. })));
    assert_eq!(
        probes,
        "right.invalid,right.invalid/fee-estimates,right.invalid"
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn fee_failover_skips_a_server_on_another_chain() {
    let expected = genesis_block(Network::Regtest).block_hash();
    let other = genesis_block(Network::Testnet).block_hash();
    let balancer = Balancer::new([
        "https://unavailable.invalid".into(),
        "https://wrong.invalid".into(),
        "https://right.invalid".into(),
    ])
    .unwrap();
    serveChains(&expected.to_string(), &other.to_string());
    let result = balancer.fee_estimates(expected).await;
    let probes = finishProbes();

    assert_eq!(result.unwrap().get(&1), Some(&2.0));
    assert_eq!(
        probes,
        "unavailable.invalid,unavailable.invalid/fee-estimates,wrong.invalid,right.invalid,right.invalid/fee-estimates"
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn an_error_keeps_only_the_start_of_a_large_body() {
    for status in [404, 500] {
        let error = EsploraError::from_client(
            operations::TIP,
            &esplora_client::Error::HttpResponse {
                status,
                message: "x".repeat(1_000_000),
            },
        );

        assert!(error.to_string().len() < 2_000, "HTTP {status}");
    }
}
