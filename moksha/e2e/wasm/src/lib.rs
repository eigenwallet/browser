#[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
compile_error!("moksha-e2e-wasm only supports wasm32-unknown-unknown");

use getrandom as _;
use getrandom_02 as _;

use automerge::transaction::Transactable;
use automerge::{ActorId, AutoCommit, ReadDoc, ROOT};
use bdk_esplora::esplora_client;
use bdk_wallet::bitcoin::consensus::encode;
use bdk_wallet::bitcoin::{Transaction, Txid};
use moksha_e2e_wire::{
    Command, CommandResult, DocumentSnapshot, Durability, Envelope, ErrorInfo, Reply,
};
use moksha_esplora_balancer::{Balancer, CachedEsploraClient, EsploraError, Operation, TimerSleeper};
use moksha_monero_balancer::Balanced;
use moksha_monero_wallet::FetchTransport;
use moksha_store::document::Document;
use monero_daemon_rpc::MoneroDaemon;
use monero_interface::{ProvidesBlockchainMeta, ProvidesUnvalidatedScannableBlocks};
use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};
use std::rc::Rc;
use std::time::Duration;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use web_sys::{console, ErrorEvent, MessageEvent, WebSocket};

#[derive(Clone)]
struct EsploraEntry {
    balancer: Rc<Balancer>,
    deadline: Duration,
}

struct MoneroEntry {
    balancer: Balanced<FetchTransport>,
    daemon: Option<Rc<MoneroDaemon<Balanced<FetchTransport>>>>,
}

#[derive(Default)]
struct PeerState {
    next_handle: u64,
    esplora: HashMap<u64, EsploraEntry>,
    monero: HashMap<u64, MoneroEntry>,
    documents: HashMap<u64, Document>,
}

impl PeerState {
    fn alloc_handle(&mut self) -> u64 {
        self.next_handle += 1;
        self.next_handle
    }
}

#[wasm_bindgen]
pub fn start(ws_url: String) {
    let ws = match WebSocket::new(&ws_url) {
        Ok(ws) => ws,
        Err(error) => {
            console::error_2(&JsValue::from_str("Failed to open WebSocket:"), &error);
            return;
        }
    };

    let state = Rc::new(RefCell::new(PeerState::default()));

    let ws_for_msg = ws.clone();
    let onmessage = Closure::<dyn FnMut(MessageEvent)>::new(move |event: MessageEvent| {
        let Some(text) = event.data().as_string() else {
            console::error_1(&JsValue::from_str("Ignoring non-text WebSocket message"));
            return;
        };

        let envelope: Envelope = match serde_json::from_str(&text) {
            Ok(envelope) => envelope,
            Err(error) => {
                console::error_1(&JsValue::from_str(&format!(
                    "Failed to decode Envelope: {error}"
                )));
                return;
            }
        };

        let state = Rc::clone(&state);
        let ws = ws_for_msg.clone();
        wasm_bindgen_futures::spawn_local(async move {
            let result = execute(state, envelope.command)
                .await
                .unwrap_or_else(CommandResult::Error);
            let reply = Reply {
                id: envelope.id,
                result,
            };
            let json = match serde_json::to_string(&reply) {
                Ok(json) => json,
                Err(error) => {
                    console::error_1(&JsValue::from_str(&format!(
                        "Failed to encode Reply: {error}"
                    )));
                    return;
                }
            };
            if let Err(error) = ws.send_with_str(&json) {
                console::error_2(&JsValue::from_str("Failed to send Reply:"), &error);
            }
        });
    });
    ws.set_onmessage(Some(onmessage.as_ref().unchecked_ref()));
    onmessage.forget();

    let onerror = Closure::<dyn FnMut(ErrorEvent)>::new(move |event: ErrorEvent| {
        console::error_2(&JsValue::from_str("WebSocket error:"), &event);
    });
    ws.set_onerror(Some(onerror.as_ref().unchecked_ref()));
    onerror.forget();
}

async fn execute(
    state: Rc<RefCell<PeerState>>,
    command: Command,
) -> Result<CommandResult, ErrorInfo> {
    match command {
        Command::Ping => Ok(CommandResult::Pong),

        Command::CreateEsploraBalancer { urls, deadline_ms } => {
            let deadline = Duration::from_millis(deadline_ms);
            let balancer = Balancer::new(urls)
                .map_err(|error| simple_error(error.to_string()))?
                .with_request_deadline(deadline);

            let mut state = state.borrow_mut();
            let handle = state.alloc_handle();
            state.esplora.insert(
                handle,
                EsploraEntry {
                    balancer: Rc::new(balancer),
                    deadline,
                },
            );
            Ok(CommandResult::Handle(handle))
        }

        Command::EsploraTipHeight { handle } => {
            let entry = esplora_entry(&state, handle)?;
            let height = entry
                .balancer
                .tip_height()
                .await
                .map_err(|error| esplora_error_info(&error))?;
            Ok(CommandResult::TipHeight(height))
        }

        Command::EsploraRawTransaction { handle, txid } => {
            let entry = esplora_entry(&state, handle)?;
            let txid: Txid = txid
                .parse()
                .map_err(|error| simple_error(format!("invalid txid: {error}")))?;
            let tx = entry
                .balancer
                .raw_transaction(txid)
                .await
                .map_err(|error| esplora_error_info(&error))?;
            Ok(CommandResult::RawTransaction(
                tx.map(|t| encode::serialize_hex(&t)),
            ))
        }

        Command::EsploraBroadcast { handle, tx_hex } => {
            let entry = esplora_entry(&state, handle)?;
            let bytes = hex::decode(&tx_hex)
                .map_err(|error| simple_error(format!("invalid tx hex: {error}")))?;
            let tx: Transaction = encode::deserialize(&bytes)
                .map_err(|error| simple_error(format!("invalid consensus transaction: {error}")))?;
            entry
                .balancer
                .broadcast(&tx)
                .await
                .map_err(|error| esplora_error_info(&error))?;
            Ok(CommandResult::BroadcastOk)
        }

        Command::EsploraCachedFeeEstimates {
            url,
            lifetime_ms,
            concurrent_calls,
            second_wave_delay_ms,
        } => {
            let inner = esplora_client::Builder::new(&url)
                .max_retries(0)
                .build_async_with_sleeper::<TimerSleeper>()
                .map_err(|error| simple_error(format!("{url} is not a usable esplora URL: {error}")))?;

            use bdk_wallet::bitcoin::{Network, blockdata::constants::genesis_block};
            let genesis = genesis_block(Network::Regtest).block_hash();
            let cached = CachedEsploraClient::new(inner, Duration::from_millis(lifetime_ms));
            let wave = futures::future::join_all((0..concurrent_calls).map(|_| {
                let client = cached.clone();
                async move { client.get_fee_estimates(genesis).await }
            }))
            .await;

            let first_wave = wave
                .into_iter()
                .map(|res| {
                    res.map(sorted_fees)
                        .map_err(|error| simple_error(error.to_string()))
                })
                .collect::<Result<Vec<_>, _>>()?;

            futures_timer::Delay::new(Duration::from_millis(second_wave_delay_ms)).await;
            let second_wave = cached
                .get_fee_estimates(genesis)
                .await
                .map(sorted_fees)
                .map_err(|error| simple_error(error.to_string()))?;

            Ok(CommandResult::CachedFeeEstimates {
                first_wave,
                second_wave,
            })
        }

        Command::EsploraCompositeTipAndGenesis { handle } => {
            let entry = esplora_entry(&state, handle)?;
            let (height, genesis_hash) = entry
                .balancer
                .call(
                    "tip height and genesis hash",
                    entry.deadline,
                    |client| async move {
                        let height = client.get_height().await.map_err(|error| {
                            EsploraError::from_client(
                                Operation::always_present("the chain tip"),
                                &error,
                            )
                        })?;
                        let genesis_hash = client.get_block_hash(0).await.map_err(|error| {
                            EsploraError::from_client(
                                Operation::always_present("the genesis block hash"),
                                &error,
                            )
                        })?;
                        Ok::<_, EsploraError>((height, genesis_hash.to_string()))
                    },
                )
                .await
                .map_err(|error| esplora_error_info(&error))?;

            Ok(CommandResult::TipAndGenesis {
                height,
                genesis_hash,
            })
        }

        Command::CreateMoneroBalancer { urls, deadline_ms } => {
            let deadline = Duration::from_millis(deadline_ms);
            let balancer = Balanced::from_urls(urls, |url: &str| FetchTransport::new(url))
                .map_err(|error| simple_error(error.to_string()))?
                .with_deadline(deadline);

            let mut state = state.borrow_mut();
            let handle = state.alloc_handle();
            state.monero.insert(
                handle,
                MoneroEntry {
                    balancer,
                    daemon: None,
                },
            );
            Ok(CommandResult::Handle(handle))
        }

        Command::MoneroRequest {
            handle,
            route,
            body,
        } => {
            let balancer = monero_balancer(&state, handle)?;
            let bytes = balancer
                .request(&route, body, None)
                .await
                .map_err(|error| monero_error_info(&error))?;
            Ok(CommandResult::Bytes(bytes))
        }

        Command::MoneroDaemonHeight { handle } => {
            let daemon = monero_daemon(&state, handle).await?;
            let height = daemon
                .latest_block_number()
                .await
                .map_err(|error| simple_error(error.to_string()))?;
            Ok(CommandResult::MoneroHeight(height))
        }

        Command::MoneroGetBlocksBin { handle } => {
            let daemon = monero_daemon(&state, handle).await?;
            let blocks = daemon
                .contiguous_scannable_blocks(1..=2)
                .await
                .map_err(|error| simple_error(error.to_string()))?;
            Ok(CommandResult::MoneroBlockCount(blocks.len()))
        }

        Command::OpenDocument { name } => {
            let document = Document::open(&name, ActorId::random(), || Ok(()))
                .await
                .map_err(store_error)?;

            let mut state = state.borrow_mut();
            let handle = state.alloc_handle();
            state.documents.insert(handle, document);
            Ok(CommandResult::Handle(handle))
        }

        Command::CloseDocument { handle } => {
            let document = state
                .borrow_mut()
                .documents
                .remove(&handle)
                .ok_or_else(|| unknown_handle("document", handle))?;
            document.wait_for_writes().await;
            Ok(CommandResult::Done)
        }

        Command::DocumentPut {
            handle,
            key,
            value,
            durability,
        } => {
            let document = document(&state, handle)?;
            let put = |document: &mut AutoCommit| Ok(document.put(ROOT, key, value)?);
            let written = match durability {
                Durability::BestEffort => document.change_best_effort(put).await,
                Durability::Required => document.change_durable(put).await,
            };
            written.map_err(store_error)?;
            Ok(CommandResult::Done)
        }

        Command::DocumentEnsureDurable { handle } => {
            document(&state, handle)?
                .ensure_durable()
                .await
                .map_err(store_error)?;
            Ok(CommandResult::Done)
        }

        Command::DocumentInspect { handle } => {
            let document = document(&state, handle)?;
            let entries = document.read(root_strings).map_err(store_error)?;
            let stats = document.diagnostics().await.map_err(store_error)?;
            Ok(CommandResult::Document(DocumentSnapshot {
                entries,
                is_durable: stats.durable,
                records: stats.records,
                unflushed_bytes: stats.unflushed_bytes,
                last_flush_error: stats.last_flush_error,
            }))
        }

        Command::ReadDocumentEntries { handle } => {
            let entries = document(&state, handle)?
                .read(root_strings)
                .map_err(store_error)?;
            Ok(CommandResult::Entries(entries))
        }

        Command::CachePut { key, value } => {
            moksha_store::cache::put(&key, &value)
                .await
                .map_err(store_error)?;
            Ok(CommandResult::Done)
        }
    }
}

fn document(state: &RefCell<PeerState>, handle: u64) -> Result<Document, ErrorInfo> {
    state
        .borrow()
        .documents
        .get(&handle)
        .cloned()
        .ok_or_else(|| unknown_handle("document", handle))
}

fn root_strings(document: &AutoCommit) -> anyhow::Result<BTreeMap<String, String>> {
    document
        .keys(ROOT)
        .map(|key| {
            let (value, _) = document
                .get(ROOT, key.as_str())?
                .ok_or_else(|| anyhow::anyhow!("The root key {key} has no value"))?;
            let value = value
                .to_str()
                .ok_or_else(|| anyhow::anyhow!("The root key {key} is not a string"))?
                .to_owned();
            Ok((key, value))
        })
        .collect()
}

fn store_error(error: impl Into<anyhow::Error>) -> ErrorInfo {
    let error = error.into();
    simple_error(format!("{error:#}"))
}

fn esplora_entry(state: &RefCell<PeerState>, handle: u64) -> Result<EsploraEntry, ErrorInfo> {
    state
        .borrow()
        .esplora
        .get(&handle)
        .cloned()
        .ok_or_else(|| unknown_handle("esplora", handle))
}

fn monero_balancer(
    state: &RefCell<PeerState>,
    handle: u64,
) -> Result<Balanced<FetchTransport>, ErrorInfo> {
    state
        .borrow()
        .monero
        .get(&handle)
        .map(|entry| entry.balancer.clone())
        .ok_or_else(|| unknown_handle("monero", handle))
}

async fn monero_daemon(
    state: &RefCell<PeerState>,
    handle: u64,
) -> Result<Rc<MoneroDaemon<Balanced<FetchTransport>>>, ErrorInfo> {
    let balancer = {
        let borrowed = state.borrow();
        let Some(entry) = borrowed.monero.get(&handle) else {
            return Err(unknown_handle("monero", handle));
        };
        if let Some(daemon) = &entry.daemon {
            return Ok(Rc::clone(daemon));
        }
        entry.balancer.clone()
    };

    let daemon = MoneroDaemon::new(balancer)
        .await
        .map_err(|error| simple_error(error.to_string()))?;
    let daemon = Rc::new(daemon);

    if let Some(entry) = state.borrow_mut().monero.get_mut(&handle) {
        entry.daemon = Some(Rc::clone(&daemon));
    }

    Ok(daemon)
}

fn sorted_fees(estimates: HashMap<u16, f64>) -> Vec<(u16, f64)> {
    let mut entries: Vec<(u16, f64)> = estimates.into_iter().collect();
    entries.sort_by_key(|(blocks, _)| *blocks);
    entries
}

fn esplora_error_info(error: &moksha_esplora_balancer::Error) -> ErrorInfo {
    let (exhausted, attempt_count) = match error {
        moksha_esplora_balancer::Error::Answered(_) => (false, None),
        moksha_esplora_balancer::Error::Exhausted { attempts, .. } => (true, Some(attempts.len())),
    };

    ErrorInfo {
        message: error.to_string(),
        exhausted,
        attempt_count,
        any_timed_out: error.any_attempt_timed_out(),
        any_stalled: false,
    }
}

fn monero_error_info(error: &moksha_monero_balancer::Error) -> ErrorInfo {
    let (exhausted, attempt_count) = match error {
        moksha_monero_balancer::Error::Answered(_) => (false, None),
        moksha_monero_balancer::Error::Exhausted { attempts, .. } => (true, Some(attempts.len())),
    };

    ErrorInfo {
        message: error.to_string(),
        exhausted,
        attempt_count,
        any_timed_out: false,
        any_stalled: error.any_attempt_stalled(),
    }
}

fn unknown_handle(kind: &str, handle: u64) -> ErrorInfo {
    simple_error(format!("unknown {kind} handle {handle}"))
}

fn simple_error(message: impl Into<String>) -> ErrorInfo {
    ErrorInfo {
        message: message.into(),
        exhausted: false,
        attempt_count: None,
        any_timed_out: false,
        any_stalled: false,
    }
}
