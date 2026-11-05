use crate::firefox::FirefoxContainer;
use anyhow::{Context, Result, bail};
use futures::{SinkExt, StreamExt};
use serde::Serialize;
use serde::de::DeserializeOwned;
use std::collections::HashMap;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use swap::network::cooperative_xmr_redeem_after_punish::CooperativeXmrRedeemRejectReason;
use swap::protocol::bob::BobState;
use swap::protocol::bob::swap::is_run_at_most_once;
use swap_env::env;
use tokio::net::TcpListener;
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::Message;
use uuid::Uuid;

const TAKER: &str = "SWAP_TEST_TAKER";

const HARNESS_PORT: u16 = 57345;

const ENGINE_STARTUP_TIMEOUT: Duration = Duration::from_secs(900);

const ENGINE_TEST_TIMEOUT: Duration = Duration::from_secs(3600);

const RECOVERY_TIMEOUT: Duration = Duration::from_secs(300);

const ENGINE_TEST: &str = "swap::remote_bob::remote_bob";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Taker {
    Desktop,
    Moksha,
}

impl Taker {
    pub fn from_env() -> Self {
        match std::env::var(TAKER) {
            Err(std::env::VarError::NotPresent) => Taker::Desktop,
            Ok(value) if value == "desktop" => Taker::Desktop,
            Ok(value) if value == "moksha" => Taker::Moksha,
            other => panic!("{TAKER} must be `desktop` or `moksha`, not {other:?}"),
        }
    }
}

#[derive(Debug, Serialize)]
enum Call {
    Setup {
        esplora_url: String,
        monero_node: String,
        maker: String,
        env_config: env::Config,
        mnemonic: Option<String>,
    },
    Sync,
    Balance,
    TransactionFee {
        txid: bitcoin::Txid,
    },
    SpendingTransactions,
    WaitUntilConfirmed {
        txid: bitcoin::Txid,
        script: bitcoin::ScriptBuf,
        confirmations: u32,
    },
    Start {
        swap_id: Uuid,
        btc_sats: u64,
        monero_receive_address: String,
    },
    Step {
        swap_id: Uuid,
    },
    Resume {
        swap_id: Uuid,
    },
    AbortSwapSetup {
        swap_id: Uuid,
    },
    Disconnect,
    RecoveredSwaps,
    State {
        swap_id: Uuid,
    },
    PeerId {
        swap_id: Uuid,
    },
    Addresses {
        peer_id: String,
    },
    MoneroAddressPool {
        swap_id: Uuid,
    },
    ApolloProgress {
        swap_id: Uuid,
    },
}

#[derive(Serialize)]
struct Request<'a> {
    id: u64,
    call: &'a Call,
}

#[derive(serde::Deserialize)]
struct Response {
    id: u64,
    result: std::result::Result<serde_json::Value, EngineError>,
}

#[derive(serde::Deserialize)]
struct EngineError {
    message: String,
    cooperative_xmr_redeem_rejection: Option<CooperativeXmrRedeemRejectReason>,
}

impl From<EngineError> for anyhow::Error {
    fn from(error: EngineError) -> Self {
        match error.cooperative_xmr_redeem_rejection {
            Some(reason) => anyhow::Error::new(reason).context(error.message),
            None => anyhow::Error::msg(error.message),
        }
    }
}

#[derive(serde::Deserialize)]
struct Ready {
    address: String,
    mnemonic: String,
}

type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<serde_json::Value>>>>>;

struct Environment {
    env_config: env::Config,
    esplora_url: String,
    monero_node: String,
    maker: String,
}

struct Connection {
    next_id: AtomicU64,
    pending: Pending,
    outgoing: mpsc::UnboundedSender<String>,
    _engine: tokio::process::Child,
    _firefox: FirefoxContainer,
}

impl Connection {
    async fn open() -> Result<Self> {
        let listener = TcpListener::bind(("127.0.0.1", HARNESS_PORT))
            .await
            .with_context(|| {
                format!("Could not bind port {HARNESS_PORT}; is another moksha test running?")
            })?;

        let firefox = FirefoxContainer::start("swap-moksha-bob-firefox", &[]).await?;
        let mut engine =
            spawn_engine_test(ENGINE_TEST, firefox.webdriver_url(), ENGINE_TEST_TIMEOUT)?;

        let stream = tokio::select! {
            accepted = tokio::time::timeout(ENGINE_STARTUP_TIMEOUT, listener.accept()) => {
                accepted
                    .context("The engine did not connect in time")?
                    .context("Could not accept the engine's connection")?
                    .0
            }
            exit = engine.wait() => bail!(
                "The engine exited before it connected: {}",
                exit.context("Could not wait for the engine")?
            ),
        };
        let socket = tokio_tungstenite::accept_async(stream)
            .await
            .context("The engine's WebSocket handshake failed")?;
        let (mut sink, mut source) = socket.split();

        let (outgoing, mut to_send) = mpsc::unbounded_channel::<String>();
        tokio::spawn(async move {
            while let Some(text) = to_send.recv().await {
                if sink.send(Message::Text(text)).await.is_err() {
                    return;
                }
            }
            let _ = sink.close().await;
        });

        let pending: Pending = Arc::default();
        let answers = pending.clone();
        tokio::spawn(async move {
            while let Some(Ok(message)) = source.next().await {
                let Message::Text(text) = message else {
                    continue;
                };
                let response: Response = match serde_json::from_str(&text) {
                    Ok(response) => response,
                    Err(error) => {
                        tracing::error!(%error, %text, "The engine sent an invalid response");
                        continue;
                    }
                };
                let waiting = answers.lock().expect("not poisoned").remove(&response.id);
                if let Some(waiting) = waiting {
                    let _ = waiting.send(response.result.map_err(anyhow::Error::from));
                }
            }
            answers.lock().expect("not poisoned").clear();
        });

        Ok(Connection {
            next_id: AtomicU64::new(0),
            pending,
            outgoing,
            _engine: engine,
            _firefox: firefox,
        })
    }

    fn send(&self, call: &Call) -> Result<oneshot::Receiver<Result<serde_json::Value>>> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (answer, answered) = oneshot::channel();
        self.pending
            .lock()
            .expect("not poisoned")
            .insert(id, answer);
        let text =
            serde_json::to_string(&Request { id, call }).context("Could not serialize a call")?;
        self.outgoing
            .send(text)
            .map_err(|_| anyhow::anyhow!("The connection to the engine is closed"))?;

        Ok(answered)
    }
}

pub struct Bob {
    connection: Mutex<Option<Arc<Connection>>>,
    environment: Environment,
    mnemonic: String,
    started_swaps: AtomicUsize,
}

impl Bob {
    pub async fn start(
        env_config: env::Config,
        esplora_url: String,
        monero_node: String,
        maker: String,
    ) -> Result<(Self, String)> {
        let environment = Environment {
            env_config,
            esplora_url,
            monero_node,
            maker,
        };
        let connection = Arc::new(Connection::open().await?);
        let ready: Ready = Self::setup(&connection, &environment, None).await?;

        let bob = Bob {
            connection: Mutex::new(Some(connection)),
            environment,
            mnemonic: ready.mnemonic,
            started_swaps: AtomicUsize::new(0),
        };
        Ok((bob, ready.address))
    }

    async fn setup(
        connection: &Connection,
        environment: &Environment,
        mnemonic: Option<String>,
    ) -> Result<Ready> {
        let call = Call::Setup {
            esplora_url: environment.esplora_url.clone(),
            monero_node: environment.monero_node.clone(),
            maker: environment.maker.clone(),
            env_config: environment.env_config,
            mnemonic,
        };
        let answered = connection.send(&call)?;
        let value = answered
            .await
            .context("The engine closed the connection during setup")?
            .context("Could not set the engine up")?;
        serde_json::from_value(value).context("Unexpected answer to the engine setup")
    }

    pub async fn reinstall(&self) -> Result<()> {
        drop(self.connection.lock().expect("not poisoned").take());

        let connection = Arc::new(Connection::open().await?);
        Self::setup(&connection, &self.environment, Some(self.mnemonic.clone())).await?;
        self.connection
            .lock()
            .expect("not poisoned")
            .replace(connection);
        Ok(())
    }

    fn send(&self, call: &Call) -> Result<oneshot::Receiver<Result<serde_json::Value>>> {
        let connection = self
            .connection
            .lock()
            .expect("not poisoned")
            .clone()
            .context("The engine is being reinstalled")?;
        connection.send(call)
    }

    async fn call<T: DeserializeOwned>(&self, call: Call) -> Result<T> {
        let answered = self.send(&call)?;
        let value = answered
            .await
            .with_context(|| format!("The engine closed the connection during {call:?}"))?
            .with_context(|| format!("The engine failed {call:?}"))?;
        serde_json::from_value(value).with_context(|| format!("Unexpected answer to {call:?}"))
    }

    pub fn started_swaps(&self) -> usize {
        self.started_swaps.load(Ordering::SeqCst)
    }

    pub async fn start_swap(
        &self,
        swap_id: Uuid,
        btc: bitcoin::Amount,
        monero_receive_address: String,
    ) -> Result<BobState> {
        self.started_swaps.fetch_add(1, Ordering::SeqCst);
        self.call(Call::Start {
            swap_id,
            btc_sats: btc.to_sat(),
            monero_receive_address,
        })
        .await
    }

    pub async fn resume(&self, swap_id: Uuid) -> Result<BobState> {
        self.call(Call::Resume { swap_id }).await
    }

    pub async fn abort_swap_setup(&self, swap_id: Uuid) -> Result<()> {
        self.call(Call::AbortSwapSetup { swap_id }).await
    }

    pub async fn stored_state(&self, swap_id: Uuid) -> Result<BobState> {
        self.call(Call::State { swap_id }).await
    }

    pub async fn recovered_swaps(&self) -> Result<Vec<Uuid>> {
        tokio::time::timeout(RECOVERY_TIMEOUT, async {
            loop {
                let recovered: Vec<Uuid> = self.call(Call::RecoveredSwaps).await?;
                if !recovered.is_empty() {
                    return Ok(recovered);
                }
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
        })
        .await
        .context("The engine recovered no swap from Apollo in time")?
    }

    pub fn disconnect(&self) {
        let answered = match self.send(&Call::Disconnect) {
            Ok(answered) => answered,
            Err(error) => {
                tracing::warn!(%error, "Could not stop the engine's event loop");
                return;
            }
        };
        tokio::spawn(async move {
            match answered.await {
                Ok(Ok(_)) => {}
                Ok(Err(error)) => {
                    tracing::warn!(%error, "The engine could not stop its event loop")
                }
                Err(_) => tracing::warn!("The engine closed the connection during Disconnect"),
            }
        });
    }

    pub async fn run_until(
        &self,
        swap_id: Uuid,
        mut state: BobState,
        is_target_state: fn(&BobState) -> bool,
    ) -> Result<BobState> {
        while !is_target_state(&state) && !swap::protocol::bob::is_swap_complete(&state) {
            let next: BobState = self.call(Call::Step { swap_id }).await?;

            if is_run_at_most_once(&state) && next == state {
                break;
            }

            state = next;
        }

        Ok(state)
    }

    pub async fn sync(&self) -> Result<()> {
        self.call(Call::Sync).await
    }

    pub async fn balance(&self) -> Result<bitcoin::Amount> {
        Ok(bitcoin::Amount::from_sat(self.call(Call::Balance).await?))
    }

    pub async fn transaction_fee(&self, txid: bitcoin::Txid) -> Result<bitcoin::Amount> {
        Ok(bitcoin::Amount::from_sat(
            self.call(Call::TransactionFee { txid }).await?,
        ))
    }

    pub async fn wait_until_confirmed(
        &self,
        txid: bitcoin::Txid,
        script: bitcoin::ScriptBuf,
        confirmations: u32,
    ) -> Result<()> {
        self.call(Call::WaitUntilConfirmed {
            txid,
            script,
            confirmations,
        })
        .await
    }

    pub async fn wallet_spending_transactions(&self) -> Result<Vec<Arc<bitcoin::Transaction>>> {
        let encoded: Vec<String> = self.call(Call::SpendingTransactions).await?;
        encoded
            .iter()
            .map(|hex| {
                bitcoin::consensus::encode::deserialize_hex(hex)
                    .map(Arc::new)
                    .context("The engine sent an invalid transaction")
            })
            .collect()
    }
}

pub(crate) struct EngineDatabase(pub(crate) Arc<Bob>);

fn not_readable<T>(method: &str) -> Result<T> {
    bail!("The moksha Bob's database does not offer {method}; add it to `EngineDatabase`")
}

#[async_trait::async_trait]
impl swap::protocol::Database for EngineDatabase {
    async fn get_peer_id(&self, swap_id: Uuid) -> Result<libp2p::PeerId> {
        let peer_id: String = self.0.call(Call::PeerId { swap_id }).await?;
        peer_id
            .parse()
            .context("The engine sent an invalid peer id")
    }

    async fn get_addresses(&self, peer_id: libp2p::PeerId) -> Result<Vec<libp2p::Multiaddr>> {
        let addresses: Vec<String> = self
            .0
            .call(Call::Addresses {
                peer_id: peer_id.to_base58(),
            })
            .await?;
        addresses
            .iter()
            .map(|address| {
                address
                    .parse()
                    .context("The engine sent an invalid address")
            })
            .collect()
    }

    async fn get_monero_address_pool(
        &self,
        swap_id: Uuid,
    ) -> Result<swap::monero::MoneroAddressPool> {
        self.0.call(Call::MoneroAddressPool { swap_id }).await
    }

    async fn get_apollo_progress(
        &self,
        swap_id: Uuid,
    ) -> Result<Option<swap::protocol::bob::ApolloProgress>> {
        self.0.call(Call::ApolloProgress { swap_id }).await
    }

    async fn get_state(&self, swap_id: Uuid) -> Result<swap::protocol::State> {
        Ok(swap::protocol::State::Bob(
            self.0.stored_state(swap_id).await?,
        ))
    }

    async fn insert_recovered_swap(&self, _: swap::protocol::RecoveredSwap) -> Result<bool> {
        not_readable("insert_recovered_swap")
    }

    async fn insert_peer_id(&self, _: Uuid, _: libp2p::PeerId) -> Result<()> {
        not_readable("insert_peer_id")
    }

    async fn insert_monero_address_pool(
        &self,
        _: Uuid,
        _: swap::monero::MoneroAddressPool,
    ) -> Result<()> {
        not_readable("insert_monero_address_pool")
    }

    async fn get_monero_addresses(&self) -> Result<Vec<monero_address::MoneroAddress>> {
        not_readable("get_monero_addresses")
    }

    async fn insert_address(&self, _: libp2p::PeerId, _: libp2p::Multiaddr) -> Result<()> {
        not_readable("insert_address")
    }

    async fn get_all_peer_addresses(
        &self,
    ) -> Result<Vec<(libp2p::PeerId, Vec<libp2p::Multiaddr>)>> {
        not_readable("get_all_peer_addresses")
    }

    async fn get_swap_start_date(&self, _: Uuid) -> Result<String> {
        not_readable("get_swap_start_date")
    }

    async fn insert_latest_state(&self, _: Uuid, _: swap::protocol::State) -> Result<()> {
        not_readable("insert_latest_state")
    }

    async fn insert_apollo_if_absent(
        &self,
        _: Uuid,
        _: swap::protocol::bob::ApolloProgress,
    ) -> Result<bool> {
        not_readable("insert_apollo_if_absent")
    }

    async fn append_apollo_progress(
        &self,
        _: Uuid,
        _: swap::protocol::bob::ApolloProgress,
    ) -> Result<()> {
        not_readable("append_apollo_progress")
    }

    async fn pending_apollo_progress(&self) -> Result<swap::protocol::PendingApollo> {
        not_readable("pending_apollo_progress")
    }

    async fn get_states(&self, _: Uuid) -> Result<Vec<swap::protocol::State>> {
        not_readable("get_states")
    }

    async fn all(&self) -> Result<Vec<(libp2p::PeerId, Uuid, swap::protocol::State)>> {
        not_readable("all")
    }

    async fn get_alice_swaps_with_pending_tx_lock(
        &self,
        _: i64,
    ) -> Result<Vec<(Uuid, swap::protocol::State)>> {
        not_readable("get_alice_swaps_with_pending_tx_lock")
    }

    async fn all_paginated(
        &self,
        _: u32,
        _: u32,
    ) -> Result<
        Vec<(
            libp2p::PeerId,
            Uuid,
            swap::protocol::State,
            swap::protocol::State,
        )>,
    > {
        not_readable("all_paginated")
    }

    async fn insert_buffered_transfer_proof(
        &self,
        _: Uuid,
        _: swap::monero::TransferProof,
    ) -> Result<()> {
        not_readable("insert_buffered_transfer_proof")
    }

    async fn get_buffered_transfer_proof(
        &self,
        _: Uuid,
    ) -> Result<Option<swap::monero::TransferProof>> {
        not_readable("get_buffered_transfer_proof")
    }

    async fn has_swap(&self, _: Uuid) -> Result<bool> {
        not_readable("has_swap")
    }

    async fn insert_new_swap(
        &self,
        _: Uuid,
        _: libp2p::PeerId,
        _: swap::protocol::State,
        _: Duration,
    ) -> Result<()> {
        not_readable("insert_new_swap")
    }
}
pub(crate) fn spawn_engine_test(
    test: &str,
    webdriver_url: &str,
    timeout: Duration,
) -> Result<tokio::process::Child> {
    tokio::process::Command::new("cargo")
        .current_dir(crate::firefox::repository().join("moksha").join("engine"))
        .args([
            "test",
            "--release",
            "--target",
            "wasm32-unknown-unknown",
            "--lib",
            "--",
            test,
            "--include-ignored",
            "--exact",
            "--nocapture",
        ])
        .env("GECKODRIVER_REMOTE", webdriver_url)
        .env_remove("GECKODRIVER")
        .env_remove("CHROMEDRIVER")
        .env_remove("CHROMEDRIVER_REMOTE")
        .env("WASM_BINDGEN_TEST_TIMEOUT", timeout.as_secs().to_string())
        .env("WASM_BINDGEN_TEST_NO_ORIGIN_ISOLATION", "1")
        .env_remove("CC")
        .env_remove("CXX")
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .kill_on_drop(true)
        .spawn()
        .context("Could not run `cargo test` for moksha-engine")
}
