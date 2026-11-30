use crate::docker::{DockerContainer, DockerNetwork, DockerVolume};
use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use std::future::Future;
use std::time::Duration;

const BITCOIND_IMAGE: &str = "bitcoin/bitcoin:28.1";
const BITCOIND_RPC_USER: &str = "admin";
const BITCOIND_RPC_PASSWORD: &str = "123";
const BITCOIND_AUTH: Option<(&str, &str)> = Some((BITCOIND_RPC_USER, BITCOIND_RPC_PASSWORD));
const BITCOIND_RPC_PORT: u16 = 18443;
const BITCOIND_P2P_PORT: u16 = 18886;
const BITCOIND_DATADIR: &str = "/home/bitcoin/.bitcoin";
const BITCOIND_WALLET: &str = "e2e";

const ELECTRS_IMAGE: &str = "vulpemventures/electrs:latest";
const ELECTRS_HTTP_PORT: u16 = 3002;
const ELECTRS_RPC_PORT: u16 = 60401;

const MONEROD_IMAGE: &str = "ghcr.io/sethforprivacy/simple-monerod:v0.18.4.0";
const MONEROD_RPC_PORT: u16 = 18089;
const MONERO_REGTEST_MINER_ADDRESS: &str =
    "44AFFq5kSiGBoZ4NMDwYtN18obc8AemS33DBLWs3H7otXft3XjrpDtQGv7SqSsaBYBb98uNbr2VBBEt7f2wfn3RVGQBEP3A";

const INITIAL_BITCOIN_BLOCKS: u64 = 101;
const INITIAL_MONERO_BLOCKS: u64 = 5;
const STARTUP_TIMEOUT: Duration = Duration::from_secs(60);
const SYNC_TIMEOUT: Duration = Duration::from_secs(30);
const POLL_INTERVAL: Duration = Duration::from_millis(150);

#[derive(Debug, Clone)]
pub struct SignedTx {
    pub txid: String,
    pub raw_hex: String,
}

pub struct BitcoinBackend {
    _electrs: DockerContainer,
    _bitcoind: DockerContainer,
    _network: DockerNetwork,
    _volume: DockerVolume,
    bitcoind_rpc_url: String,
    esplora_url: String,
    mining_address: String,
    client: reqwest::Client,
}

impl BitcoinBackend {
    pub async fn start() -> Result<Self> {
        let network = DockerNetwork::create("e2e-btc-net").await?;
        let volume = DockerVolume::create("e2e-btc-vol").await?;
        let client = reqwest::Client::new();

        let bitcoind = DockerContainer::run(
            "e2e-bitcoind",
            &[
                "--entrypoint".into(),
                "/opt/bitcoin-28.1/bin/bitcoind".into(),
                "--network".into(),
                network.name().to_owned(),
                "--network-alias".into(),
                "bitcoind".into(),
                "--volume".into(),
                format!("{}:{BITCOIND_DATADIR}", volume.name()),
                "-p".into(),
                format!("127.0.0.1::{BITCOIND_RPC_PORT}"),
                BITCOIND_IMAGE.into(),
                "-server".into(),
                "-regtest".into(),
                "-acceptnonstdtxn=0".into(),
                "-blocksxor=0".into(),
                "-listen=1".into(),
                "-prune=0".into(),
                "-rpcallowip=0.0.0.0/0".into(),
                "-rpcbind=0.0.0.0".into(),
                format!("-rpcuser={BITCOIND_RPC_USER}"),
                format!("-rpcpassword={BITCOIND_RPC_PASSWORD}"),
                "-printtoconsole".into(),
                "-fallbackfee=0.0002".into(),
                format!("-datadir={BITCOIND_DATADIR}"),
                format!("-rpcport={BITCOIND_RPC_PORT}"),
                format!("-port={BITCOIND_P2P_PORT}"),
                "-rest".into(),
                "-datacarriersize=10000".into(),
            ],
        )
        .await?;

        let rpc_port = bitcoind.host_port(BITCOIND_RPC_PORT).await?;
        let bitcoind_rpc_url = format!("http://127.0.0.1:{rpc_port}");

        wait_for_container(&bitcoind, STARTUP_TIMEOUT, "bitcoind RPC", || async {
            json_rpc(
                &client,
                &bitcoind_rpc_url,
                BITCOIND_AUTH,
                "getblockchaininfo",
                json!([]),
            )
            .await
            .is_ok()
        })
        .await?;

        json_rpc(
            &client,
            &bitcoind_rpc_url,
            BITCOIND_AUTH,
            "createwallet",
            json!([BITCOIND_WALLET]),
        )
        .await
        .context("Failed to create regtest wallet in bitcoind")?;

        let wallet_rpc_url = format!("{bitcoind_rpc_url}/wallet/{BITCOIND_WALLET}");
        let mining_address = json_rpc(
            &client,
            &wallet_rpc_url,
            BITCOIND_AUTH,
            "getnewaddress",
            json!([]),
        )
        .await
        .context("Failed to derive mining address")?
        .as_str()
        .context("bitcoind getnewaddress returned a non-string")?
        .to_owned();

        json_rpc(
            &client,
            &wallet_rpc_url,
            BITCOIND_AUTH,
            "generatetoaddress",
            json!([INITIAL_BITCOIN_BLOCKS, &mining_address]),
        )
        .await
        .context("Failed to mine initial regtest blocks")?;

        let electrs = DockerContainer::run(
            "e2e-electrs",
            &[
                "--entrypoint".into(),
                "/build/electrs".into(),
                "--network".into(),
                network.name().to_owned(),
                "--volume".into(),
                format!("{}:{BITCOIND_DATADIR}", volume.name()),
                "-p".into(),
                format!("127.0.0.1::{ELECTRS_HTTP_PORT}"),
                ELECTRS_IMAGE.into(),
                "--network=regtest".into(),
                format!("--daemon-dir={BITCOIND_DATADIR}"),
                format!("--daemon-rpc-addr=bitcoind:{BITCOIND_RPC_PORT}"),
                format!("--cookie={BITCOIND_RPC_USER}:{BITCOIND_RPC_PASSWORD}"),
                format!("--http-addr=0.0.0.0:{ELECTRS_HTTP_PORT}"),
                format!("--electrum-rpc-addr=0.0.0.0:{ELECTRS_RPC_PORT}"),
                "--cors=*".into(),
            ],
        )
        .await?;

        let electrs_port = electrs.host_port(ELECTRS_HTTP_PORT).await?;
        let esplora_url = format!("http://127.0.0.1:{electrs_port}");

        let backend = Self {
            _electrs: electrs,
            _bitcoind: bitcoind,
            _network: network,
            _volume: volume,
            bitcoind_rpc_url,
            esplora_url,
            mining_address,
            client,
        };

        backend
            .wait_for_electrs_tip_with_timeout(INITIAL_BITCOIN_BLOCKS as u32, STARTUP_TIMEOUT)
            .await?;

        Ok(backend)
    }

    pub fn esplora_url(&self) -> &str {
        &self.esplora_url
    }

    pub async fn mine_blocks(&self, count: u64) -> Result<u32> {
        json_rpc(
            &self.client,
            &self.wallet_rpc_url(),
            BITCOIND_AUTH,
            "generatetoaddress",
            json!([count, &self.mining_address]),
        )
        .await
        .with_context(|| format!("Failed to mine {count} regtest blocks"))?;

        let height = json_rpc(
            &self.client,
            &self.bitcoind_rpc_url,
            BITCOIND_AUTH,
            "getblockcount",
            json!([]),
        )
        .await
        .context("Failed to read bitcoind block count")?
        .as_u64()
        .context("bitcoind getblockcount returned a non-integer")?;

        u32::try_from(height).context("Bitcoin tip height overflowed u32")
    }

    pub async fn genesis_hash(&self) -> Result<String> {
        let hash = json_rpc(
            &self.client,
            &self.bitcoind_rpc_url,
            BITCOIND_AUTH,
            "getblockhash",
            json!([0]),
        )
        .await
        .context("Failed to read genesis block hash")?;
        Ok(hash
            .as_str()
            .context("bitcoind getblockhash returned a non-string")?
            .to_owned())
    }

    pub async fn create_signed_tx(&self) -> Result<SignedTx> {
        let wallet_url = self.wallet_rpc_url();

        let destination = json_rpc(
            &self.client,
            &wallet_url,
            BITCOIND_AUTH,
            "getnewaddress",
            json!([]),
        )
        .await
        .context("Failed to create destination address")?
        .as_str()
        .context("getnewaddress returned a non-string")?
        .to_owned();

        let unsigned_hex = json_rpc(
            &self.client,
            &wallet_url,
            BITCOIND_AUTH,
            "createrawtransaction",
            json!([[], { destination: 0.01 }]),
        )
        .await
        .context("Failed to create raw transaction")?
        .as_str()
        .context("createrawtransaction returned a non-string")?
        .to_owned();

        let funded = json_rpc(
            &self.client,
            &wallet_url,
            BITCOIND_AUTH,
            "fundrawtransaction",
            json!([unsigned_hex]),
        )
        .await
        .context("Failed to fund raw transaction")?;
        let funded_hex = funded["hex"]
            .as_str()
            .context("fundrawtransaction response lacked `hex`")?;

        let signed = json_rpc(
            &self.client,
            &wallet_url,
            BITCOIND_AUTH,
            "signrawtransactionwithwallet",
            json!([funded_hex]),
        )
        .await
        .context("Failed to sign raw transaction")?;

        if signed["complete"].as_bool() != Some(true) {
            bail!("signrawtransactionwithwallet did not complete: {signed}");
        }
        let raw_hex = signed["hex"]
            .as_str()
            .context("signrawtransactionwithwallet response lacked `hex`")?
            .to_owned();

        let decoded = json_rpc(
            &self.client,
            &self.bitcoind_rpc_url,
            BITCOIND_AUTH,
            "decoderawtransaction",
            json!([&raw_hex]),
        )
        .await
        .context("Failed to decode signed transaction")?;
        let txid = decoded["txid"]
            .as_str()
            .context("decoderawtransaction response lacked `txid`")?
            .to_owned();

        Ok(SignedTx { txid, raw_hex })
    }

    pub async fn tx_in_mempool(&self, txid: &str) -> Result<bool> {
        let mempool = json_rpc(
            &self.client,
            &self.bitcoind_rpc_url,
            BITCOIND_AUTH,
            "getrawmempool",
            json!([]),
        )
        .await
        .context("Failed to read bitcoind mempool")?;
        let txids = mempool
            .as_array()
            .context("bitcoind getrawmempool returned a non-array")?;
        Ok(txids.iter().any(|entry| entry.as_str() == Some(txid)))
    }

    pub async fn wait_for_electrs_tip(&self, expected_height: u32) -> Result<()> {
        self.wait_for_electrs_tip_with_timeout(expected_height, SYNC_TIMEOUT)
            .await
    }

    async fn wait_for_electrs_tip_with_timeout(
        &self,
        expected_height: u32,
        timeout: Duration,
    ) -> Result<()> {
        let url = format!("{}/blocks/tip/height", self.esplora_url);
        let what = format!("electrs tip height {expected_height}");
        wait_for_container(&self._electrs, timeout, &what, || async {
            let Ok(response) = self.client.get(&url).send().await else {
                return false;
            };
            if !response.status().is_success() {
                return false;
            }
            let Ok(text) = response.text().await else {
                return false;
            };
            text.trim()
                .parse::<u32>()
                .is_ok_and(|height| height >= expected_height)
        })
        .await
    }

    pub async fn wait_for_electrs_tx(&self, txid: &str) -> Result<()> {
        let url = format!("{}/tx/{txid}", self.esplora_url);
        let what = format!("electrs to index tx {txid}");
        wait_for_container(&self._electrs, SYNC_TIMEOUT, &what, || async {
            self.client
                .get(&url)
                .send()
                .await
                .is_ok_and(|response| response.status().is_success())
        })
        .await
    }

    fn wallet_rpc_url(&self) -> String {
        format!("{}/wallet/{BITCOIND_WALLET}", self.bitcoind_rpc_url)
    }
}

pub struct MoneroBackend {
    _monerod: DockerContainer,
    monerod_url: String,
    client: reqwest::Client,
}

impl MoneroBackend {
    pub async fn start() -> Result<Self> {
        let client = reqwest::Client::new();
        let monerod = DockerContainer::run(
            "e2e-monerod",
            &[
                "--entrypoint".into(),
                "".into(),
                "-p".into(),
                format!("127.0.0.1::{MONEROD_RPC_PORT}"),
                MONEROD_IMAGE.into(),
                "monerod".into(),
                "--log-level=1".into(),
                "--non-interactive".into(),
                "--regtest".into(),
                "--offline".into(),
                "--rpc-payment-allow-free-loopback".into(),
                "--confirm-external-bind".into(),
                "--no-igd".into(),
                "--hide-my-port".into(),
                "--rpc-bind-ip=0.0.0.0".into(),
                format!("--rpc-bind-port={MONEROD_RPC_PORT}"),
                "--data-dir=/tmp/monero".into(),
                "--fixed-difficulty=1".into(),
                "--disable-rpc-ban".into(),
                "--rpc-access-control-origins=*".into(),
            ],
        )
        .await?;

        let rpc_port = monerod.host_port(MONEROD_RPC_PORT).await?;
        let monerod_url = format!("http://127.0.0.1:{rpc_port}");

        let backend = Self {
            _monerod: monerod,
            monerod_url,
            client,
        };

        wait_for_container(&backend._monerod, STARTUP_TIMEOUT, "monerod RPC", || async {
            backend.height().await.is_ok_and(|height| height >= 1)
        })
        .await?;
        backend.mine_blocks(INITIAL_MONERO_BLOCKS).await?;

        Ok(backend)
    }

    pub fn monerod_url(&self) -> &str {
        &self.monerod_url
    }

    pub async fn height(&self) -> Result<u64> {
        let url = format!("{}/json_rpc", self.monerod_url);
        let result = json_rpc(&self.client, &url, None, "get_block_count", json!({}))
            .await
            .context("Failed to call monerod get_block_count")?;
        result["count"]
            .as_u64()
            .context("monerod get_block_count response lacked integer `count`")
    }

    pub async fn mine_blocks(&self, count: u64) -> Result<u64> {
        let url = format!("{}/json_rpc", self.monerod_url);
        let result = json_rpc(
            &self.client,
            &url,
            None,
            "generateblocks",
            json!({
                "amount_of_blocks": count,
                "wallet_address": MONERO_REGTEST_MINER_ADDRESS,
            }),
        )
        .await
        .with_context(|| format!("Failed to mine {count} regtest Monero blocks"))?;

        result["height"]
            .as_u64()
            .context("monerod generateblocks response lacked integer `height`")
    }
}

async fn wait_for_container<F, Fut>(
    container: &DockerContainer,
    timeout: Duration,
    what: &str,
    mut ready: F,
) -> Result<()>
where
    F: FnMut() -> Fut,
    Fut: Future<Output = bool>,
{
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        if ready().await {
            return Ok(());
        }
        if !container.is_running().await {
            let logs = container.logs_tail(40).await;
            bail!("Container exited while waiting for {what}:\n{logs}");
        }
        if tokio::time::Instant::now() >= deadline {
            let logs = container.logs_tail(40).await;
            bail!("Timed out after {timeout:?} waiting for {what}:\n{logs}");
        }
        tokio::time::sleep(POLL_INTERVAL).await;
    }
}

async fn json_rpc(
    client: &reqwest::Client,
    url: &str,
    auth: Option<(&str, &str)>,
    method: &str,
    params: Value,
) -> Result<Value> {
    let version = if auth.is_some() { "1.0" } else { "2.0" };
    let mut request = client.post(url).json(&json!({
        "jsonrpc": version,
        "id": "e2e",
        "method": method,
        "params": params,
    }));
    if let Some((user, password)) = auth {
        request = request.basic_auth(user, Some(password));
    }

    let response = request
        .send()
        .await
        .with_context(|| format!("JSON-RPC {method} request to {url} failed"))?;

    let status = response.status();
    let mut body: Value = response
        .json()
        .await
        .with_context(|| format!("JSON-RPC {method} returned non-JSON ({status})"))?;

    if !body["error"].is_null() {
        bail!("JSON-RPC {method} error ({status}): {}", body["error"]);
    }
    if !status.is_success() {
        bail!("JSON-RPC {method} failed with HTTP {status}: {body}");
    }

    Ok(body["result"].take())
}
