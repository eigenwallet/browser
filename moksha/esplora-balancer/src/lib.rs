#![warn(unused_crate_dependencies)]

#[cfg(test)]
wasm_bindgen_test::wasm_bindgen_test_configure!(run_in_dedicated_worker);

#[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
compile_error!("moksha-esplora-balancer only supports wasm32-unknown-unknown");

use getrandom_02 as _;

mod broadcast;
mod cached_client;
pub mod classify;
mod deadline;
mod error;
mod quorum;

pub use cached_client::CachedEsploraClient;
pub use classify::{Classify, Verdict};
pub use error::{Absence, Attempt, Error, EsploraError, Operation};

use bdk_esplora::esplora_client;
use bdk_esplora::EsploraAsyncExt;
use bdk_wallet::bitcoin::{BlockHash, Script, Transaction, Txid};
use bdk_wallet::chain::spk_client::{FullScanRequest, FullScanResponse, SyncRequest, SyncResponse};
use deadline::{race, within, WithinError};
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
    expected_genesis: Cell<Option<BlockHash>>,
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
            expected_genesis: Cell::new(None),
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
        let prefer = |offset: usize, index| {
            let current = self.preferred.get();
            if (0..offset).any(|i| (start + i) % count == current) {
                self.preferred.set(index);
            }
        };
        let mut attempts = Vec::new();

        for offset in 0..count {
            let index = (start + offset) % count;
            let backend = &self.backends[index];

            let outcome = self.attempt(backend, operation, deadline, &work).await;

            let error = match outcome {
                Ok(value) => {
                    prefer(offset, index);
                    error::log_attempts(operation, &attempts, "answered");
                    return Ok(value);
                }
                Err(error) => error,
            };

            let verdict = error.verdict();
            let error: anyhow::Error = error.into();

            if verdict == Verdict::Answer {
                prefer(offset, index);
                error::log_attempts(operation, &attempts, "answered");
                return Err(Error::Answered(error));
            }

            attempts.push(Attempt {
                url: backend.url.clone(),
                error,
            });
        }

        error::log_attempts(operation, &attempts, "exhausted");
        Err(Error::Exhausted {
            operation,
            attempts,
        })
    }

    async fn attempt<T, E, Fut>(
        &self,
        backend: &Backend,
        operation: &'static str,
        deadline: Duration,
        work: impl FnOnce(Client) -> Fut,
    ) -> Result<T, WithinError<E>>
    where
        Fut: Future<Output = Result<T, E>>,
        E: Classify + Into<anyhow::Error>,
    {
        let run = async {
            let client = &backend.client;
            let expected = self.expected_genesis.get();
            client
                .verify_before_request(expected)
                .await
                .map_err(WithinError::Genesis)?;
            let answer = work(client.clone()).await;

            if operation != operations::BROADCAST.name {
                client
                    .verify_after_request(self.expected_genesis.get())
                    .await
                    .map_err(WithinError::Genesis)?;
            }
            answer.map_err(WithinError::Work)
        };
        within(operation, deadline, run).await
    }

    pub async fn check_genesis(&self, expected: BlockHash) -> Result<(), Error> {
        self.expected_genesis.set(Some(expected));
        self.call(operations::GENESIS.name, self.request_deadline, |_| {
            std::future::ready(Ok::<_, EsploraError>(()))
        })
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

    pub async fn fee_estimates(&self, genesis: BlockHash) -> Result<HashMap<u16, f64>, Error> {
        self.call(
            "fee estimates",
            self.request_deadline,
            |client| async move { client.get_fee_estimates(genesis).await },
        )
        .await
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
                client.check_scan_chain(request.chain_tip()).await?;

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
                client.check_scan_chain(request.chain_tip()).await?;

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

fn verify_genesis(expected: BlockHash, served: BlockHash) -> Result<(), EsploraError> {
    if served != expected {
        return Err(EsploraError::WrongChain { expected, served });
    }
    Ok(())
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

#[cfg(test)]
mod tests;
