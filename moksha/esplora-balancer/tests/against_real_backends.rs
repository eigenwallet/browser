mod browser_tests {
    use futures::future::{select, Either};
    use moksha_esplora_balancer::{Balancer, CachedEsploraClient, Error, TimerSleeper};
    use serde::Deserialize;
    use std::future::Future;
    use std::time::Duration;
    use wasm_bindgen::{JsCast, JsValue};
    use wasm_bindgen_futures::JsFuture;
    use web_sys::{Request, RequestInit, Response, WorkerGlobalScope};

    const CONTROL: &str = "http://127.0.0.1:57346";
    const DEADLINE: Duration = Duration::from_secs(2);

    #[derive(Deserialize)]
    struct Backend {
        id: u64,
        url: String,
    }

    fn balancer(urls: impl IntoIterator<Item = String>) -> Balancer {
        Balancer::new(urls)
            .expect("the URLs are all well formed")
            .with_request_deadline(DEADLINE)
    }

    fn transaction() -> bdk_wallet::bitcoin::Transaction {
        bdk_wallet::bitcoin::Transaction {
            version: bdk_wallet::bitcoin::transaction::Version::TWO,
            lock_time: bdk_wallet::bitcoin::absolute::LockTime::ZERO,
            input: Vec::new(),
            output: Vec::new(),
        }
    }

    async fn canned(status: u16, content_type: &str, body: &str) -> Backend {
        let specification = serde_json::json!({
            "kind": "canned",
            "status": status,
            "content_type": content_type,
            "body": body,
        });
        serde_json::from_str(&control("POST", "/spawn", &specification.to_string()).await)
            .expect("the fixture should describe its backend")
    }

    async fn black_hole() -> Backend {
        serde_json::from_str(&control("POST", "/spawn", r#"{"kind":"black_hole"}"#).await)
            .expect("the fixture should describe its black hole")
    }

    async fn fee_estimates() -> Backend {
        canned(200, "application/json", r#"{"1":20.0,"6":10.0,"144":1.0}"#).await
    }

    fn cached_client(backend: &Backend, lifetime: Duration) -> CachedEsploraClient {
        let inner = bdk_esplora::esplora_client::Builder::new(&backend.url)
            .max_retries(0)
            .build_async_with_sleeper::<TimerSleeper>()
            .expect("the fixture URL is valid");
        CachedEsploraClient::new(inner, lifetime)
    }

    async fn requests(backend: &Backend) -> usize {
        control("GET", &format!("/requests/{}", backend.id), "")
            .await
            .parse()
            .expect("the fixture returns a request count")
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires CORS-enabled native browser fixture"]
    async fn concurrent_client_clones_share_one_fee_fetch() {
        let backend = fee_estimates().await;
        let client = cached_client(&backend, Duration::from_secs(30));
        let answers = futures::future::join_all((0..8).map(|_| {
            let client = client.clone();
            async move {
                client
                    .get_fee_estimates()
                    .await
                    .expect("fetch fee estimates")
            }
        }))
        .await;

        for estimates in answers {
            assert_eq!(estimates.len(), 3);
            assert_eq!(estimates.get(&6), Some(&10.0));
        }
        client
            .get_fee_estimates()
            .await
            .expect("reuse fee estimates");
        assert_eq!(requests(&backend).await, 1);
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires CORS-enabled native browser fixture"]
    async fn expired_fee_estimates_are_fetched_again() {
        let backend = fee_estimates().await;
        let client = cached_client(&backend, Duration::from_millis(20));
        let first = client.get_fee_estimates().await.expect("initial estimates");
        futures_timer::Delay::new(Duration::from_millis(30)).await;
        let second = client
            .get_fee_estimates()
            .await
            .expect("refreshed estimates");

        assert_eq!(first, second);
        assert_eq!(requests(&backend).await, 2);
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires CORS-enabled native browser fixture"]
    async fn independently_created_clients_have_separate_fee_caches() {
        let first = fee_estimates().await;
        let second = canned(200, "application/json", r#"{"6":30.0}"#).await;
        let lifetime = Duration::from_secs(30);
        let first_client = cached_client(&first, lifetime);
        let second_client = cached_client(&second, lifetime);

        for _ in 0..2 {
            assert_eq!(
                first_client.get_fee_estimates().await.unwrap().get(&6),
                Some(&10.0)
            );
            assert_eq!(
                second_client.get_fee_estimates().await.unwrap().get(&6),
                Some(&30.0)
            );
        }
        assert_eq!(requests(&first).await, 1);
        assert_eq!(requests(&second).await, 1);

        cached_client(&first, lifetime)
            .get_fee_estimates()
            .await
            .expect("a new client owns its own cache even for the same URL");
        assert_eq!(requests(&first).await, 2);
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires CORS-enabled native browser fixture"]
    async fn failed_fee_fetches_are_not_cached() {
        for (status, body) in [(503, "unavailable"), (200, "invalid JSON")] {
            let backend = canned(status, "application/json", body).await;
            let client = cached_client(&backend, Duration::from_secs(30));
            assert!(client.get_fee_estimates().await.is_err());
            assert!(client.get_fee_estimates().await.is_err());
            assert_eq!(requests(&backend).await, 2);
        }
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires CORS-enabled native browser fixture"]
    async fn balancer_reuses_empty_fee_estimates() {
        let backend = canned(200, "application/json", "{}").await;
        let balancer = balancer([backend.url.clone()]);
        assert!(balancer.fee_estimates().await.unwrap().is_empty());
        assert!(balancer.fee_estimates().await.unwrap().is_empty());
        assert_eq!(requests(&backend).await, 1);
    }

    async fn healthy_tip(height: &str) -> Backend {
        canned(200, "text/plain", height).await
    }

    async fn control(method: &str, path: &str, body: &str) -> String {
        let options = RequestInit::new();
        options.set_method(method);
        if !body.is_empty() {
            options.set_body(&JsValue::from_str(body));
        }
        let request = Request::new_with_str_and_init(&format!("{CONTROL}{path}"), &options)
            .expect("build fixture control request");
        if !body.is_empty() {
            request
                .headers()
                .set("Content-Type", "application/json")
                .expect("set fixture control content type");
        }
        let scope = js_sys::global()
            .dyn_into::<WorkerGlobalScope>()
            .expect("browser integration tests run in a Worker");
        let response = JsFuture::from(scope.fetch_with_request(&request))
            .await
            .expect("reach the native browser fixture")
            .dyn_into::<Response>()
            .expect("the browser fixture should return an HTTP response");
        assert!(
            response.ok(),
            "the browser fixture answered with HTTP {}",
            response.status()
        );
        JsFuture::from(response.text().expect("request fixture response text"))
            .await
            .expect("read fixture response text")
            .as_string()
            .expect("the fixture response should be text")
    }

    async fn finishes<T>(future: impl Future<Output = T>) -> T {
        futures::pin_mut!(future);
        match select(future, futures_timer::Delay::new(DEADLINE * 3)).await {
            Either::Left((output, _)) => output,
            Either::Right(_) => panic!("the browser request outlived the balancer deadline"),
        }
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires CORS-enabled native browser fixture"]
    async fn a_missing_transaction_is_answered_by_the_first_backend() {
        let missing = canned(404, "text/plain", "Not Found").await;
        let stalled = black_hole().await;
        let balancer = balancer([missing.url, stalled.url]);

        let answer = balancer
            .raw_transaction(
                "0000000000000000000000000000000000000000000000000000000000000001"
                    .parse()
                    .expect("a txid"),
            )
            .await
            .expect("a 404 on this endpoint is an answer, not a failure");

        assert!(answer.is_none());
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires CORS-enabled native browser fixture"]
    async fn a_missing_endpoint_is_not_an_answer() {
        let missing = canned(404, "text/plain", "Not Found").await;
        let healthy = fee_estimates().await;
        let balancer = balancer([missing.url, healthy.url]);

        let estimates = balancer
            .fee_estimates()
            .await
            .expect("the second backend serves the endpoint");

        assert_eq!(estimates.get(&6), Some(&10.0));
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires CORS-enabled native browser fixture"]
    async fn a_server_error_moves_on_and_a_working_backend_answers() {
        let bad_gateway = canned(502, "text/plain", "bad gateway").await;
        let timeout = canned(504, "text/plain", "gateway timeout").await;
        let healthy = healthy_tip("800000").await;
        let balancer = balancer([bad_gateway.url, timeout.url, healthy.url]);

        assert_eq!(
            balancer
                .tip_height()
                .await
                .expect("the third backend is up"),
            800_000
        );
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires CORS-enabled native browser fixture"]
    async fn a_backend_that_is_not_an_esplora_is_passed_over() {
        let nonsense = canned(200, "text/html", "<html>hello</html>").await;
        let healthy = healthy_tip("800000").await;
        let balancer = balancer([nonsense.url, healthy.url]);

        assert_eq!(
            balancer
                .tip_height()
                .await
                .expect("the second backend is up"),
            800_000
        );
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires CORS-enabled native browser fixture"]
    async fn a_stalled_backend_does_not_stop_the_wallet() {
        let stalled = black_hole().await;
        let healthy = healthy_tip("800000").await;
        let balancer = balancer([stalled.url, healthy.url]);

        let height = finishes(balancer.tip_height())
            .await
            .expect("the second backend is up");
        assert_eq!(height, 800_000);
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires CORS-enabled native browser fixture"]
    async fn every_backend_failing_is_an_error_and_never_an_empty_answer() {
        let first = canned(502, "text/plain", "bad gateway").await;
        let second = canned(503, "text/plain", "unavailable").await;
        let balancer = balancer([first.url, second.url]);

        let result = balancer
            .raw_transaction(
                "0000000000000000000000000000000000000000000000000000000000000001"
                    .parse()
                    .expect("a txid"),
            )
            .await;
        let Err(Error::Exhausted { attempts, .. }) = result else {
            panic!("no backend answered, so this must not look like an answer");
        };
        assert_eq!(attempts.len(), 2);
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires CORS-enabled native browser fixture"]
    async fn a_rejected_broadcast_is_the_node_speaking_and_stands() {
        let first = canned(
            400,
            "text/plain",
            "sendrawtransaction RPC error: min relay fee not met",
        )
        .await;
        let second = canned(
            400,
            "text/plain",
            "sendrawtransaction RPC error: min relay fee not met",
        )
        .await;
        let balancer = balancer([first.url, second.url]);

        let Err(error) = balancer.broadcast(&transaction()).await else {
            panic!("the node refused the transaction");
        };
        assert!(!error.any_attempt_timed_out());
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires CORS-enabled native browser fixture"]
    async fn a_broadcast_that_already_landed_is_not_reported_as_a_failure() {
        let known = canned(
            400,
            "text/plain",
            "sendrawtransaction RPC error: txn-already-known",
        )
        .await;
        balancer([known.url])
            .broadcast(&transaction())
            .await
            .expect("already known is where we wanted it");
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires CORS-enabled native browser fixture"]
    async fn a_quorum_ignores_a_backend_that_is_behind() {
        let behind = healthy_tip("799000").await;
        let first = healthy_tip("800000").await;
        let second = healthy_tip("800000").await;
        let agreed = balancer([behind.url, first.url, second.url])
            .agreed_tip_height(3)
            .await
            .expect("all three answered");
        assert_eq!(agreed, 799_000);
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires CORS-enabled native browser fixture"]
    async fn a_quorum_that_cannot_form_says_so() {
        let healthy = healthy_tip("800000").await;
        let broken = canned(502, "text/plain", "nope").await;
        assert!(matches!(
            balancer([healthy.url, broken.url])
                .agreed_tip_height(2)
                .await,
            Err(Error::Exhausted { .. })
        ));
    }
}
