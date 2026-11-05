#![warn(unused_crate_dependencies)]

#[cfg(test)]
wasm_bindgen_test::wasm_bindgen_test_configure!(run_in_dedicated_worker);

#[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
compile_error!("moksha-monero-balancer only supports wasm32-unknown-unknown");

use getrandom_02 as _;

pub mod classify;
mod error;

pub use classify::{Classify, Verdict};
pub use error::{Attempt, Error, Failure, NoNodes};

use futures::future::{select, Either};
use monero_daemon_rpc::HttpTransport;
use monero_interface::InterfaceError;
use std::future::Future;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

#[cfg(test)]
mod platform_tests {
    use std::time::Duration;
    use wasm_bindgen_test::wasm_bindgen_test;

    #[wasm_bindgen_test]
    async fn standalone_timer_uses_the_javascript_backend() {
        futures_timer::Delay::new(Duration::from_millis(1)).await;
    }
}

pub const REQUEST: Duration = Duration::from_secs(180);

struct Node<T> {
    url: String,
    transport: T,
}

impl<T: Clone> Clone for Node<T> {
    fn clone(&self) -> Self {
        Self {
            url: self.url.clone(),
            transport: self.transport.clone(),
        }
    }
}

pub struct Balanced<T: HttpTransport> {
    nodes: Vec<Node<T>>,
    preferred: AtomicUsize,
    deadline: Duration,
}

impl<T: HttpTransport> Clone for Balanced<T> {
    fn clone(&self) -> Self {
        Self {
            nodes: self.nodes.clone(),
            preferred: AtomicUsize::new(self.preferred.load(Ordering::Relaxed)),
            deadline: self.deadline,
        }
    }
}

impl<T: HttpTransport> Balanced<T> {
    pub fn from_urls<I, S, F>(urls: I, transport: F) -> Result<Self, NoNodes>
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
        F: Fn(&str) -> T,
    {
        let nodes = urls
            .into_iter()
            .map(|url| {
                let url = url.into();
                let transport = transport(&url);

                Node { url, transport }
            })
            .collect::<Vec<_>>();

        if nodes.is_empty() {
            return Err(NoNodes);
        }

        Ok(Self {
            nodes,
            preferred: AtomicUsize::new(0),
            deadline: REQUEST,
        })
    }

    pub fn with_deadline(mut self, deadline: Duration) -> Self {
        self.deadline = deadline;
        self
    }

    pub fn urls(&self) -> impl Iterator<Item = &str> {
        self.nodes.iter().map(|node| node.url.as_str())
    }

    pub async fn request(
        &self,
        route: &str,
        body: Vec<u8>,
        response_size_limit: Option<usize>,
    ) -> Result<Vec<u8>, Error> {
        let count = self.nodes.len();
        let start = self.preferred.load(Ordering::Relaxed);
        let mut attempts = Vec::new();

        for offset in 0..count {
            let index = (start + offset) % count;
            let node = &self.nodes[index];

            let attempt = node
                .transport
                .post(route, body.clone(), response_size_limit);

            let failure = match race(self.deadline, attempt).await {
                Some(Ok(bytes)) => {
                    self.preferred.store(index, Ordering::Relaxed);

                    return Ok(bytes);
                }
                Some(Err(error)) if error.verdict() == Verdict::Answer => {
                    self.preferred.store(index, Ordering::Relaxed);

                    return Err(Error::Answered(error));
                }
                Some(Err(error)) => {
                    tracing::debug!(
                        url = %node.url,
                        %route,
                        %error,
                        remaining = count - offset - 1,
                        "Monero node did not answer; trying the next",
                    );

                    Failure::Reported(error)
                }
                None => {
                    tracing::debug!(
                        url = %node.url,
                        %route,
                        seconds = self.deadline.as_secs(),
                        "Monero node did not answer in time; trying the next",
                    );

                    Failure::Stalled(self.deadline)
                }
            };

            attempts.push(Attempt {
                url: node.url.clone(),
                error: failure,
            });
        }

        Err(Error::Exhausted {
            route: route.to_string(),
            attempts,
        })
    }
}

impl<T: HttpTransport> HttpTransport for Balanced<T> {
    fn post(
        &self,
        route: &str,
        body: Vec<u8>,
        response_size_limit: Option<usize>,
    ) -> impl Send + Future<Output = Result<Vec<u8>, InterfaceError>> {
        async move {
            self.request(route, body, response_size_limit)
                .await
                .map_err(InterfaceError::from)
        }
    }
}

async fn race<T>(deadline: Duration, work: impl Future<Output = T>) -> Option<T> {
    futures::pin_mut!(work);

    match select(work, futures_timer::Delay::new(deadline)).await {
        Either::Left((output, _)) => Some(output),
        Either::Right(_) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use std::sync::Arc;

    use js_sys as _;
    use send_wrapper as _;
    use serde as _;
    use serde_json as _;
    use wasm_bindgen as _;
    use wasm_bindgen_futures as _;
    use web_sys as _;

    enum Reply {
        Now(Result<&'static [u8], InterfaceError>),
        Never,
    }

    fn unreachable_node() -> Reply {
        Reply::Now(Err(InterfaceError::InterfaceError(
            "connection refused".to_owned(),
        )))
    }

    fn our_own_fault() -> Reply {
        Reply::Now(Err(InterfaceError::InternalError(
            "range's from wasn't representable".to_owned(),
        )))
    }

    #[derive(Clone)]
    struct Scripted {
        calls: Arc<AtomicUsize>,
        reply: fn(usize) -> Reply,
    }

    impl HttpTransport for Scripted {
        fn post(
            &self,
            _route: &str,
            _body: Vec<u8>,
            _limit: Option<usize>,
        ) -> impl Send + Future<Output = Result<Vec<u8>, InterfaceError>> {
            let call = self.calls.fetch_add(1, Ordering::Relaxed) + 1;

            match (self.reply)(call) {
                Reply::Now(answer) => Either::Left(std::future::ready(answer.map(<[u8]>::to_vec))),
                Reply::Never => Either::Right(std::future::pending()),
            }
        }
    }

    fn balanced(reply: fn(usize) -> Reply) -> (Balanced<Scripted>, Arc<AtomicUsize>) {
        let calls = Arc::new(AtomicUsize::new(0));
        let transport = Scripted {
            calls: Arc::clone(&calls),
            reply,
        };

        let balancer = Balanced::from_urls(
            ["http://a.invalid", "http://b.invalid", "http://c.invalid"],
            |_url| transport.clone(),
        )
        .expect("three URLs is not none")
        .with_deadline(Duration::from_millis(50));

        (balancer, calls)
    }

    fn asked(counter: &AtomicUsize) -> usize {
        counter.load(Ordering::Relaxed)
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn a_balancer_over_nothing_is_refused_at_construction() {
        let empty: [String; 0] = [];

        let result = Balanced::from_urls(empty, |_url| Scripted {
            calls: Arc::new(AtomicUsize::new(0)),
            reply: |_| Reply::Now(Ok(b"")),
        });

        assert_eq!(result.err(), Some(NoNodes));
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn an_answer_stops_the_search() {
        let (balancer, counter) = balanced(|_| our_own_fault());

        let result = balancer.request("json_rpc", Vec::new(), None).await;

        assert_eq!(asked(&counter), 1);
        assert!(matches!(result, Err(Error::Answered(_))));
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn a_dead_node_is_passed_over() {
        let (balancer, counter) = balanced(|call| match call {
            1 => unreachable_node(),
            _ => Reply::Now(Ok(b"{}")),
        });

        let result = balancer.request("get_height", Vec::new(), None).await;

        assert_eq!(asked(&counter), 2);
        assert_eq!(result.expect("the second node answered"), b"{}");
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn exhaustion_is_an_error_and_names_every_node() {
        let (balancer, counter) = balanced(|_| unreachable_node());

        let result = balancer.request("get_height", Vec::new(), None).await;

        assert_eq!(asked(&counter), 3);

        let Err(Error::Exhausted { attempts, .. }) = result else {
            panic!("every node failed, so this cannot be an answer");
        };

        assert_eq!(attempts.len(), 3);
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn a_failure_costs_its_node_the_starting_position() {
        let (balancer, counter) = balanced(|call| match call {
            1 => unreachable_node(),
            _ => Reply::Now(Ok(b"")),
        });

        let _ = balancer.request("get_height", Vec::new(), None).await;
        assert_eq!(
            asked(&counter),
            2,
            "the first node failed and the second answered"
        );

        let _ = balancer.request("get_height", Vec::new(), None).await;

        assert_eq!(asked(&counter), 3);
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn a_stall_is_failed_over_from_rather_than_waited_out() {
        let (balancer, counter) = balanced(|call| match call {
            1 => Reply::Never,
            _ => Reply::Now(Ok(b"answered")),
        });

        let result = balancer.request("get_height", Vec::new(), None).await;

        assert_eq!(asked(&counter), 2);
        assert_eq!(result.expect("the second node answered"), b"answered");
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn a_broadcast_that_stalled_everywhere_is_reported_as_ambiguous() {
        let (balancer, _) = balanced(|_| Reply::Never);

        let Err(error) = balancer
            .request("send_raw_transaction", Vec::new(), None)
            .await
        else {
            panic!("nothing answered, so this cannot be a success");
        };

        assert!(error.any_attempt_stalled());
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn a_refusal_every_node_reported_is_not_ambiguous() {
        let (balancer, _) = balanced(|_| unreachable_node());

        let Err(error) = balancer
            .request("send_raw_transaction", Vec::new(), None)
            .await
        else {
            panic!("no node answered");
        };

        assert!(!error.any_attempt_stalled());
    }
}
