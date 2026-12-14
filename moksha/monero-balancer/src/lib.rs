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
        let mut stalls = 0;
        let operation = match route.trim_start_matches('/') {
            "get_height" => "height",
            "get_blocks.bin" => "block scan",
            "get_transactions" => "transaction lookup",
            "send_raw_transaction" => "transaction broadcast",
            "get_output_distribution.bin" | "get_outs.bin" => "decoy selection",
            "json_rpc" => "JSON-RPC",
            _ => "other",
        };

        for offset in 0..count {
            let index = (start + offset) % count;
            let node = &self.nodes[index];

            let attempt = node
                .transport
                .post(route, body.clone(), response_size_limit);

            let failure = match race(self.deadline, attempt).await {
                Some(Ok(bytes)) => {
                    self.preferred.store(index, Ordering::Relaxed);

                    if offset > 0 {
                        tracing::debug!(
                            operation,
                            failed_attempts = offset,
                            stalls,
                            "Monero node answered after failover"
                        );
                    }

                    return Ok(bytes);
                }
                Some(Err(error)) if error.verdict() == Verdict::Answer => {
                    self.preferred.store(index, Ordering::Relaxed);

                    return Err(Error::Answered(error));
                }
                Some(Err(error)) => Failure::Reported(error),
                None => {
                    stalls += 1;
                    Failure::Stalled(self.deadline)
                }
            };

            attempts.push(Attempt {
                url: node.url.clone(),
                error: failure,
            });
        }

        tracing::warn!(
            operation,
            failed_attempts = count,
            stalls,
            "No Monero node answered"
        );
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

    #[derive(Clone)]
    struct OwnFault {
        calls: Arc<AtomicUsize>,
    }

    impl HttpTransport for OwnFault {
        fn post(
            &self,
            _route: &str,
            _body: Vec<u8>,
            _limit: Option<usize>,
        ) -> impl Send + Future<Output = Result<Vec<u8>, InterfaceError>> {
            self.calls.fetch_add(1, Ordering::Relaxed);

            std::future::ready(Err(InterfaceError::InternalError(
                "range's from wasn't representable".to_owned(),
            )))
        }
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn an_answer_stops_the_search() {
        let calls = Arc::new(AtomicUsize::new(0));
        let transport = OwnFault {
            calls: Arc::clone(&calls),
        };
        let balancer = Balanced::from_urls(
            ["http://a.invalid", "http://b.invalid", "http://c.invalid"],
            |_url| transport.clone(),
        )
        .expect("three URLs is not none");

        let result = balancer.request("json_rpc", Vec::new(), None).await;

        assert_eq!(calls.load(Ordering::Relaxed), 1);
        assert!(matches!(result, Err(Error::Answered(_))));
    }
}
