mod browser_tests {
    use futures::future::{select, Either};
    use moksha_monero_balancer::{Balanced, Error, NoNodes};
    use monero_daemon_rpc::{HttpTransport, MoneroDaemon};
    use monero_interface::InterfaceError;
    use send_wrapper::SendWrapper;
    use serde::Deserialize;
    use std::future::Future;
    use std::time::Duration;
    use wasm_bindgen::{JsCast, JsValue};
    use wasm_bindgen_futures::JsFuture;
    use web_sys::{Request, RequestInit, Response, WorkerGlobalScope};

    const CONTROL: &str = "http://127.0.0.1:57346";
    const DEADLINE: Duration = Duration::from_secs(2);

    #[derive(Clone)]
    struct Fetch {
        base_url: String,
    }

    impl HttpTransport for Fetch {
        fn post(
            &self,
            route: &str,
            body: Vec<u8>,
            response_size_limit: Option<usize>,
        ) -> impl Send + Future<Output = Result<Vec<u8>, InterfaceError>> {
            let url = format!("{}/{}", self.base_url, route.trim_start_matches('/'));
            let route = route.to_owned();

            SendWrapper::new(async move {
                let options = RequestInit::new();
                options.set_method("POST");
                options.set_body(&js_sys::Uint8Array::from(body.as_slice()).into());
                let request = Request::new_with_str_and_init(&url, &options)
                    .map_err(|error| interface_error(&url, &error))?;
                let content_type = if route.ends_with(".bin") {
                    "application/octet-stream"
                } else {
                    "application/json"
                };
                request
                    .headers()
                    .set("Content-Type", content_type)
                    .map_err(|error| interface_error(&url, &error))?;
                let scope = js_sys::global()
                    .dyn_into::<WorkerGlobalScope>()
                    .map_err(|_| {
                        InterfaceError::InternalError(
                            "the browser integration test is not running in a Worker".to_owned(),
                        )
                    })?;
                let response = JsFuture::from(scope.fetch_with_request(&request))
                    .await
                    .map_err(|error| interface_error(&url, &error))?
                    .dyn_into::<Response>()
                    .map_err(|_| {
                        InterfaceError::InterfaceError(format!(
                            "{url} returned a value that was not an HTTP response"
                        ))
                    })?;
                let status = response.status();
                if !(200..300).contains(&status) {
                    return Err(InterfaceError::InterfaceError(format!(
                        "{url} answered with HTTP {status}"
                    )));
                }
                let buffer = JsFuture::from(
                    response
                        .array_buffer()
                        .map_err(|error| interface_error(&url, &error))?,
                )
                .await
                .map_err(|error| interface_error(&url, &error))?;
                let bytes = js_sys::Uint8Array::new(&buffer).to_vec();
                if let Some(limit) = response_size_limit {
                    if bytes.len() > limit {
                        return Err(InterfaceError::InterfaceError(format!(
                            "{url} returned {} bytes, more than the {limit} byte limit",
                            bytes.len()
                        )));
                    }
                }
                Ok(bytes)
            })
        }
    }

    fn interface_error(url: &str, error: &JsValue) -> InterfaceError {
        InterfaceError::InterfaceError(format!("{url}: {error:?}"))
    }

    fn balanced(urls: impl IntoIterator<Item = String>) -> Balanced<Fetch> {
        Balanced::from_urls(urls, |url| Fetch {
            base_url: url.trim_end_matches('/').to_owned(),
        })
        .expect("the URLs are not none")
        .with_deadline(DEADLINE)
    }

    #[derive(Deserialize)]
    struct Node {
        id: u64,
        url: String,
    }

    async fn canned(status: u16, body: &str) -> Node {
        let specification = serde_json::json!({
            "kind": "canned",
            "status": status,
            "content_type": "application/json",
            "body": body,
        });
        serde_json::from_str(&control("POST", "/spawn", &specification.to_string()).await)
            .expect("the fixture should describe its node")
    }

    async fn black_hole() -> Node {
        serde_json::from_str(&control("POST", "/spawn", r#"{"kind":"black_hole"}"#).await)
            .expect("the fixture should describe its black hole")
    }

    async fn healthy() -> Node {
        canned(
            200,
            r#"{"id":0,"jsonrpc":"2.0","result":{"count":3300000}}"#,
        )
        .await
    }

    async fn refusing() -> Node {
        canned(
            200,
            r#"{"id":0,"jsonrpc":"2.0","error":{"code":-32601,"message":"Method not found"}}"#,
        )
        .await
    }

    async fn bad_gateway() -> Node {
        canned(502, "bad gateway").await
    }

    async fn requests(node: &Node) -> usize {
        control("GET", &format!("/requests/{}", node.id), "")
            .await
            .parse()
            .expect("the fixture request count should be an integer")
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
    async fn a_dead_node_is_passed_over_and_a_healthy_one_answers() {
        let dead = bad_gateway().await;
        let alive = healthy().await;
        let balancer = balanced([dead.url.clone(), alive.url.clone()]);

        let body = balancer
            .request("json_rpc", Vec::new(), None)
            .await
            .expect("the second node is up");
        assert!(String::from_utf8_lossy(&body).contains("3300000"));
        assert_eq!(requests(&dead).await, 1);
        assert_eq!(requests(&alive).await, 1);
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires CORS-enabled native browser fixture"]
    async fn a_stalled_node_is_failed_over_from_within_the_deadline() {
        let stalled = black_hole().await;
        let alive = healthy().await;
        let balancer = balanced([stalled.url.clone(), alive.url]);

        let body = finishes(balancer.request("json_rpc", Vec::new(), None))
            .await
            .expect("the second node is up");
        assert!(String::from_utf8_lossy(&body).contains("3300000"));
        assert_eq!(requests(&stalled).await, 1);
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires CORS-enabled native browser fixture"]
    async fn a_daemons_own_refusal_comes_back_verbatim_and_does_not_fan_out() {
        let refused = refusing().await;
        let spare = healthy().await;
        let balancer = balanced([refused.url, spare.url.clone()]);

        let body = balancer
            .request("json_rpc", Vec::new(), None)
            .await
            .expect("a 200 is a successful request whatever the daemon put in it");
        let answer: serde_json::Value =
            serde_json::from_slice(&body).expect("the refusal should remain valid JSON");
        assert_eq!(answer["error"]["code"], -32601);
        assert_eq!(requests(&spare).await, 0);
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires CORS-enabled native browser fixture"]
    async fn every_node_failing_is_an_error_that_names_all_of_them() {
        let first = bad_gateway().await;
        let second = canned(500, "no").await;
        let balancer = balanced([first.url.clone(), second.url.clone()]);

        let Err(error @ Error::Exhausted { .. }) =
            balancer.request("get_height", Vec::new(), None).await
        else {
            panic!("no node answered, so this must not look like an answer");
        };
        let Error::Exhausted { attempts, .. } = &error else {
            unreachable!("matched an exhausted error above")
        };
        assert_eq!(attempts.len(), 2);
        let message = error.to_string();
        assert!(message.contains(&first.url), "{message}");
        assert!(message.contains(&second.url), "{message}");
        assert!(message.contains("502"), "{message}");
        assert!(message.contains("500"), "{message}");
        assert!(!error.any_attempt_stalled());
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires CORS-enabled native browser fixture"]
    async fn the_node_that_answered_keeps_the_starting_position() {
        let dead = bad_gateway().await;
        let alive = healthy().await;
        let balancer = balanced([dead.url.clone(), alive.url.clone()]);

        for _ in 0..3 {
            balancer
                .request("json_rpc", Vec::new(), None)
                .await
                .expect("the second node is up");
        }
        assert_eq!(requests(&dead).await, 1);
        assert_eq!(requests(&alive).await, 3);
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires CORS-enabled native browser fixture"]
    async fn a_stalled_node_is_reported_as_possibly_having_received_the_request() {
        let stalled = black_hole().await;
        let balancer = balanced([stalled.url]);

        let Err(error) = finishes(balancer.request("send_raw_transaction", Vec::new(), None)).await
        else {
            panic!("nothing answered");
        };
        assert!(error.any_attempt_stalled());
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires CORS-enabled native browser fixture"]
    async fn a_balancer_over_no_urls_is_refused_at_construction() {
        let empty: [String; 0] = [];
        let result = Balanced::from_urls(empty, |url| Fetch {
            base_url: url.to_owned(),
        });
        assert_eq!(result.err(), Some(NoNodes));
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires CORS-enabled native browser fixture"]
    async fn a_daemon_can_be_opened_on_a_balancer_whose_first_node_is_down() {
        let dead = bad_gateway().await;
        let alive = canned(200, r#"[{"id":0,"jsonrpc":"2.0","result":"00"}]"#).await;
        let balancer = balanced([dead.url.clone(), alive.url]);

        MoneroDaemon::new(balancer)
            .await
            .expect("the second node answered the version probe");
        assert_eq!(requests(&dead).await, 1);
    }
}
