#![warn(unused_crate_dependencies)]

#[cfg(test)]
wasm_bindgen_test::wasm_bindgen_test_configure!(run_in_dedicated_worker);

#[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
compile_error!("moksha-esplora-balancer only supports wasm32-unknown-unknown");

use getrandom_02 as _;

mod cached_client;
pub mod classify;
mod error;

pub use cached_client::CachedEsploraClient;
pub use classify::{Classify, Verdict};
pub use error::{Absence, Attempt, Error, EsploraError, Operation};

use bdk_esplora::esplora_client;
use bdk_esplora::EsploraAsyncExt;
use bdk_wallet::bitcoin::{Script, Transaction, Txid};
use bdk_wallet::chain::spk_client::{FullScanRequest, FullScanResponse, SyncRequest, SyncResponse};
use futures::future::{select, Either};
use std::cell::Cell;
use std::collections::HashMap;
use std::future::Future;
use std::time::Duration;

pub const REQUEST: Duration = Duration::from_secs(60);

pub const FULL_SCAN: Duration = Duration::from_secs(300);

pub const SYNC: Duration = Duration::from_secs(180);

pub const SCRIPT_STATUS: Duration = Duration::from_secs(120);

mod operations {
    use crate::Operation;

    pub const TIP: Operation = Operation::always_present("the chain tip");
    pub const FEES: Operation = Operation::always_present("fee estimates");
    pub const HISTORY: Operation = Operation::always_present("a page of script history");
    pub const BROADCAST: Operation = Operation::always_present("a transaction broadcast");
    pub const SCAN: Operation = Operation::always_present("a chain scan");
    pub const SYNC_OP: Operation = Operation::always_present("a chain sync");
    pub const RAW_TX: Operation = Operation::may_be_absent("a raw transaction");
    pub const GENESIS: Operation = Operation::always_present("the genesis block hash");
}

pub type Client = CachedEsploraClient;

#[derive(Clone)]
pub struct TimerSleeper;

impl esplora_client::Sleeper for TimerSleeper {
    type Sleep = futures_timer::Delay;

    fn sleep(dur: Duration) -> Self::Sleep {
        futures_timer::Delay::new(dur)
    }
}

const MAX_RETRIES_PER_BACKEND: usize = 0;

const FEE_CACHE_LIFETIME: Duration = Duration::from_secs(30);

struct Backend {
    url: String,
    client: Client,
}

pub struct Balancer {
    backends: Vec<Backend>,
    preferred: Cell<usize>,
    request_deadline: Duration,
}

impl Balancer {
    pub fn new(urls: impl IntoIterator<Item = String>) -> anyhow::Result<Self> {
        let backends = urls
            .into_iter()
            .map(|url| {
                let client = esplora_client::Builder::new(&url)
                    .max_retries(MAX_RETRIES_PER_BACKEND)
                    .build_async_with_sleeper::<TimerSleeper>()
                    .map_err(|error| {
                        anyhow::anyhow!("{url} is not a usable esplora URL: {error}")
                    })?;

                let client = CachedEsploraClient::new(client, FEE_CACHE_LIFETIME);
                Ok(Backend { url, client })
            })
            .collect::<anyhow::Result<Vec<_>>>()?;

        anyhow::ensure!(!backends.is_empty(), "No esplora URL was given");

        Ok(Self {
            backends,
            preferred: Cell::new(0),
            request_deadline: REQUEST,
        })
    }

    pub fn with_request_deadline(mut self, deadline: Duration) -> Self {
        self.request_deadline = deadline;
        self
    }

    pub fn urls(&self) -> impl Iterator<Item = &str> {
        self.backends.iter().map(|backend| backend.url.as_str())
    }

    pub async fn call<T, E, F, Fut>(
        &self,
        operation: &'static str,
        deadline: Duration,
        work: F,
    ) -> Result<T, Error>
    where
        F: Fn(Client) -> Fut,
        Fut: Future<Output = Result<T, E>>,
        E: Classify + Into<anyhow::Error>,
    {
        let count = self.backends.len();
        let start = self.preferred.get();
        let mut attempts = Vec::new();

        for offset in 0..count {
            let index = (start + offset) % count;
            let backend = &self.backends[index];

            let outcome = within(
                operation,
                deadline,
                work(backend.client.clone()),
                &backend.url,
            )
            .await;

            let error = match outcome {
                Ok(value) => {
                    self.preferred.set(index);
                    return Ok(value);
                }
                Err(error) => error,
            };

            let verdict = error.verdict();
            let throttled = error.rate_limited();
            let error: anyhow::Error = error.into();

            if verdict == Verdict::Answer {
                self.preferred.set(index);

                return Err(Error::Answered(error));
            }

            if throttled {
                tracing::warn!(
                    url = %backend.url,
                    %operation,
                    remaining = count - offset - 1,
                    "esplora backend is rate-limiting us; trying the next. \
                     Requests from this address are being refused, not lost — \
                     adding backends on the same address may not help",
                );
            } else {
                tracing::debug!(
                    url = %backend.url,
                    %operation,
                    error = %error,
                    remaining = count - offset - 1,
                    "esplora backend did not answer; trying the next",
                );
            }

            attempts.push(Attempt {
                url: backend.url.clone(),
                error,
            });
        }

        Err(Error::Exhausted {
            operation,
            attempts,
        })
    }

    pub async fn quorum<T, E, F, Fut>(
        &self,
        operation: &'static str,
        deadline: Duration,
        want: usize,
        work: F,
    ) -> Result<Vec<T>, Error>
    where
        F: Fn(Client) -> Fut,
        Fut: Future<Output = Result<T, E>>,
        E: Classify + Into<anyhow::Error>,
    {
        let want = want.clamp(1, self.backends.len());

        let mut running = self
            .backends
            .iter()
            .map(|backend| {
                let url = backend.url.as_str();
                let running = work(backend.client.clone());

                async move { (url, within(operation, deadline, running, url).await) }
            })
            .collect::<futures::stream::FuturesUnordered<_>>();

        let mut answers = Vec::new();
        let mut attempts = Vec::new();

        while let Some((url, outcome)) = futures::StreamExt::next(&mut running).await {
            match outcome {
                Ok(answer) => answers.push(answer),
                Err(error) => attempts.push(Attempt {
                    url: url.to_string(),
                    error: error.into(),
                }),
            }

            if answers.len() >= want {
                return Ok(answers);
            }
        }

        Err(Error::Exhausted {
            operation,
            attempts,
        })
    }

    pub async fn agreed_tip_height(&self, want: usize) -> Result<u32, Error> {
        let heights = self
            .quorum(
                "the chain tip",
                self.request_deadline,
                want,
                |client| async move {
                    client
                        .get_height()
                        .await
                        .map_err(|error| EsploraError::from_client(operations::TIP, &error))
                },
            )
            .await?;

        heights.into_iter().min().ok_or(Error::Exhausted {
            operation: "the chain tip",
            attempts: Vec::new(),
        })
    }

    pub async fn genesis_hash(&self) -> Result<String, Error> {
        self.call(
            "the genesis block hash",
            self.request_deadline,
            |client| async move {
                client
                    .get_block_hash(0)
                    .await
                    .map(|hash| hash.to_string())
                    .map_err(|error| EsploraError::from_client(operations::GENESIS, &error))
            },
        )
        .await
    }

    pub async fn tip_height(&self) -> Result<u32, Error> {
        self.call(
            "the chain tip",
            self.request_deadline,
            |client| async move {
                client
                    .get_height()
                    .await
                    .map_err(|error| EsploraError::from_client(operations::TIP, &error))
            },
        )
        .await
    }

    pub async fn fee_estimates(&self) -> Result<HashMap<u16, f64>, Error> {
        self.call(
            "fee estimates",
            self.request_deadline,
            |client| async move {
                client
                    .get_fee_estimates()
                    .await
                    .map_err(|error| EsploraError::from_client(operations::FEES, &error))
            },
        )
        .await
    }

    pub async fn raw_transaction_quorum(
        &self,
        txid: Txid,
        want: usize,
    ) -> Result<Option<Transaction>, Error> {
        let answers = self
            .quorum(
                "a raw transaction",
                self.request_deadline,
                want,
                |client| async move {
                    client
                        .get_tx(&txid)
                        .await
                        .map_err(|error| EsploraError::from_client(operations::RAW_TX, &error))
                },
            )
            .await?;

        Ok(answers.into_iter().flatten().next())
    }

    pub async fn raw_transaction(&self, txid: Txid) -> Result<Option<Transaction>, Error> {
        self.call(
            "a raw transaction",
            self.request_deadline,
            move |client| async move {
                client
                    .get_tx(&txid)
                    .await
                    .map_err(|error| EsploraError::from_client(operations::RAW_TX, &error))
            },
        )
        .await
    }

    pub async fn broadcast(&self, transaction: &Transaction) -> Result<(), Error> {
        self.call("a transaction broadcast", self.request_deadline, |client| {
            let transaction = transaction.clone();

            async move {
                let Err(error) = client.broadcast(&transaction).await else {
                    return Ok(());
                };

                let error = EsploraError::from_client(operations::BROADCAST, &error);

                match already_known(&error) {
                    true => Ok(()),
                    false => Err(error),
                }
            }
        })
        .await
    }

    pub async fn full_scan<K, F>(
        &self,
        request: F,
        stop_gap: usize,
        parallel_requests: usize,
    ) -> Result<FullScanResponse<K>, Error>
    where
        K: Ord + Clone + Send + 'static,
        F: Fn() -> anyhow::Result<FullScanRequest<K>>,
    {
        self.call("a chain scan", FULL_SCAN, |client| {
            let request = request();

            async move {
                let request = request?;

                client
                    .full_scan(request, stop_gap, parallel_requests)
                    .await
                    .map_err(|error| EsploraError::from_client(operations::SCAN, &error))
                    .map_err(anyhow::Error::new)
            }
        })
        .await
    }

    pub async fn sync<I, F>(
        &self,
        request: F,
        parallel_requests: usize,
    ) -> Result<SyncResponse, Error>
    where
        I: Send + 'static,
        F: Fn() -> anyhow::Result<SyncRequest<I>>,
    {
        self.call("a chain sync", SYNC, |client| {
            let request = request();

            async move {
                let request = request?;

                client
                    .sync(request, parallel_requests)
                    .await
                    .map_err(|error| EsploraError::from_client(operations::SYNC_OP, &error))
                    .map_err(anyhow::Error::new)
            }
        })
        .await
    }
}

fn already_known(error: &EsploraError) -> bool {
    let EsploraError::Http {
        status, message, ..
    } = error
    else {
        return false;
    };

    if !(400..500).contains(status) {
        return false;
    }

    let message = message.to_ascii_lowercase();

    message.contains("txn-already-known")
        || message.contains("txn-already-in-mempool")
        || message.contains("transaction outputs already in utxo set")
        || message.contains("transaction already in block chain")
}

pub async fn script_history(
    client: &Client,
    script: &Script,
    last_seen: Option<Txid>,
) -> Result<Vec<esplora_client::Tx>, EsploraError> {
    request(
        operations::HISTORY,
        client.scripthash_txs(script, last_seen),
    )
    .await
}

pub async fn tip_height_of(client: &Client) -> Result<u32, EsploraError> {
    request(operations::TIP, client.get_height()).await
}

async fn request<T, E: std::borrow::Borrow<esplora_client::Error>>(
    operation: Operation,
    work: impl Future<Output = Result<T, E>>,
) -> Result<T, EsploraError> {
    match race(REQUEST, work).await {
        Some(answer) => {
            answer.map_err(|error| EsploraError::from_client(operation, error.borrow()))
        }
        None => Err(EsploraError::Timeout {
            operation: operation.name,
            deadline: REQUEST,
        }),
    }
}

async fn within<T, E: Classify + Into<anyhow::Error>>(
    operation: &'static str,
    deadline: Duration,
    work: impl Future<Output = Result<T, E>>,
    url: &str,
) -> Result<T, WithinError<E>> {
    let Some(answer) = race(deadline, work).await else {
        tracing::debug!(%url, %operation, seconds = deadline.as_secs(), "esplora backend did not answer in time");

        return Err(WithinError::Timeout(EsploraError::Timeout {
            operation,
            deadline,
        }));
    };

    answer.map_err(WithinError::Work)
}

enum WithinError<E> {
    Work(E),
    Timeout(EsploraError),
}

impl<E: Classify> Classify for WithinError<E> {
    fn verdict(&self) -> Verdict {
        match self {
            Self::Work(error) => error.verdict(),
            Self::Timeout(error) => error.verdict(),
        }
    }
}

impl<E: Into<anyhow::Error>> From<WithinError<E>> for anyhow::Error {
    fn from(error: WithinError<E>) -> Self {
        match error {
            WithinError::Work(error) => error.into(),
            WithinError::Timeout(error) => anyhow::Error::new(error),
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
    use std::cell::RefCell;

    use js_sys as _;
    use serde as _;
    use serde_json as _;
    use wasm_bindgen as _;
    use wasm_bindgen_futures as _;
    use web_sys as _;

    fn balancer() -> Balancer {
        Balancer::new(
            ["http://a.invalid", "http://b.invalid", "http://c.invalid"].map(String::from),
        )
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
    fn only_a_refusal_for_a_known_transaction_is_already_broadcast() {
        for (status, message, known) in [
            (400, "txn-already-known", true),
            (400, "txn-already-in-mempool", true),
            (400, "Transaction outputs already in utxo set", true),
            (400, "Transaction already in block chain", true),
            (400, "min relay fee not met, 100 < 141", false),
            (400, "bad-txns-inputs-missingorspent", false),
            (400, "txn-same-nonwitness-data-in-mempool", false),
            (502, "upstream said txn-already-known", false),
        ] {
            let error = EsploraError::Http {
                operation: "a transaction broadcast",
                status,
                message: message.into(),
            };

            assert_eq!(already_known(&error), known, "{status} {message}");
        }
    }
}
