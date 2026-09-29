use crate::channel::{
    Command, CommandRequest, Emitter, EngineEvent, LockBitcoinApproval, MakerMultiaddr,
    MoneroNodeUrl, SwapDriverKind, SwapDriverPhase, SwapDriverSnapshot, SwapDriverTransition,
    SwapDriverTransitionKind, SwapStartRequest, SwapStartResponse, SwapStartStep,
};
use crate::swap_drivers::{DriverCancellation, DriverExit, SwapDriverHandle};
use anyhow::Context;
use bdk_wallet::bitcoin::Network;
use futures::channel::oneshot;
use serde::Deserialize;
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::time::Duration;
use wasm_bindgen::JsCast;
use wasm_bindgen::prelude::*;
use wasm_bindgen_test::wasm_bindgen_test;
use web_sys::{Request, RequestInit, Response};

const CONTROL_URL: &str = "http://127.0.0.1:57345";

const FUNDING_TIMEOUT: Duration = Duration::from_secs(120);

const QUOTES: usize = 3;

const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Deserialize)]
struct Setup {
    esplora_url: String,
    blackhole_url: String,
    monero_nodes: Vec<MoneroNodeUrl>,
    maker: MakerMultiaddr,
    monero_receive_address: String,
    btc_sats: u64,
    funding_sats: u64,
    disabled_transfer_proof: bool,
    disabled_encrypted_signature: bool,
    maker_hermes: bool,
    outcome: Outcome,
}

#[derive(Debug, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Outcome {
    Redeemed,
    Refunded,
    Rejected,
    Denied,
    Concurrent,
}

const REJECTION: [&str; 2] = ["Swap rejected", "Anti-spam deposit ratio"];

thread_local! {
    static MILESTONES: RefCell<Vec<&'static str>> = const { RefCell::new(Vec::new()) };

    static WALLET_ADDRESS: RefCell<Option<String>> = const { RefCell::new(None) };

    static WALLET_MNEMONIC: RefCell<Option<String>> = const { RefCell::new(None) };

    static CONFIRMED_SATS: RefCell<u64> = const { RefCell::new(0) };

    static EVENT_LOOPS: Cell<(i64, i64)> = const { Cell::new((0, 0)) };

    static OUTCOME: Cell<Option<Outcome>> = const { Cell::new(None) };

    static COMMAND_COMPLETIONS: RefCell<HashMap<String, Option<String>>> = RefCell::new(HashMap::new());

    static DRIVER_SNAPSHOT: RefCell<Option<Vec<SwapDriverSnapshot>>> = const { RefCell::new(None) };

    static DRIVER_TRANSITIONS: RefCell<Vec<SwapDriverTransition>> = const { RefCell::new(Vec::new()) };

    static SWAP_MILESTONES: RefCell<HashMap<uuid::Uuid, Vec<&'static str>>> = RefCell::new(HashMap::new());
    static SWAP_PROGRESS_COUNTS: RefCell<HashMap<uuid::Uuid, usize>> = RefCell::new(HashMap::new());

    static MAKER_QUOTED: Cell<bool> = const { Cell::new(false) };

    static START_APPROVALS: Cell<u64> = const { Cell::new(0) };
}

const APPROVAL_DELAY: Duration = Duration::from_secs(5);

const APPROVAL_ORDER: [(&str, &str); 2] = [
    ("approval_requested", "approval_granted"),
    ("approval_granted", "btc_locked"),
];

fn answer_approval(approval: &LockBitcoinApproval) {
    record("approval_requested");

    if seen("btc_locked") {
        record("btc_locked_before_request");
    }

    let request_id = approval.request_id.clone();
    let accept = OUTCOME.with(Cell::get) != Some(Outcome::Denied);

    wasm_bindgen_futures::spawn_local(async move {
        swap_p2p::timer::sleep(APPROVAL_DELAY).await;

        if seen("btc_locked") {
            record("btc_locked_before_answer");
        }

        record(if accept {
            "approval_granted"
        } else {
            "approval_denied"
        });

        crate::engine::submit(CommandRequest {
            request_id: uuid::Uuid::new_v4().to_string(),
            command: Command::ResolveApproval { request_id, accept },
        })
        .expect("the engine should still be waiting for the approval it asked for");
    });
}

fn answer_swap_start(request: &SwapStartRequest) {
    let SwapStartStep::Approve {
        details,
        answer: None,
        ..
    } = &request.step
    else {
        return;
    };
    let request_id = request
        .request_id
        .clone()
        .expect("a pending swap-start approval must carry its request id");
    let swap_id = details.swap_id;
    record_swap(swap_id, "approval_requested");

    let sequence = START_APPROVALS.with(|count| {
        let sequence = count.get();
        count.set(sequence + 1);
        sequence
    });
    let delay = APPROVAL_DELAY + Duration::from_secs(sequence * 3);

    wasm_bindgen_futures::spawn_local(async move {
        swap_p2p::timer::sleep(delay).await;
        assert!(
            !seen_swap(swap_id, "btc_locked"),
            "swap {swap_id} locked Bitcoin before its start-flow approval"
        );
        record_swap(swap_id, "approval_granted");

        send_engine_command(
            Command::ResolveSwapStart {
                request_id,
                response: SwapStartResponse::Approval(true),
            },
            "approve the swap start",
        )
        .await;
    });
}

const LOOP_STARTED: &str = "Event loop task started";
const LOOP_STOPPED: &str = "Event loop task stopped";

fn count_event_loops(log: &str) {
    let (started, stopped) = EVENT_LOOPS.with(Cell::get);

    if log.contains(LOOP_STARTED) {
        EVENT_LOOPS.with(|slot| slot.set((started + 1, stopped)));
    } else if log.contains(LOOP_STOPPED) {
        EVENT_LOOPS.with(|slot| slot.set((started, stopped + 1)));
    }
}

async fn settled_event_loops() -> (i64, i64) {
    let deadline = crate::wallet::now_secs() + SHUTDOWN_TIMEOUT.as_secs();

    loop {
        let counts = EVENT_LOOPS.with(Cell::get);
        let (started, stopped) = counts;

        if started == stopped || crate::wallet::now_secs() >= deadline {
            return counts;
        }

        swap_p2p::timer::sleep(Duration::from_millis(50)).await;
    }
}

fn assert_one_event_loop(expected: usize, after: &str) {
    let (started, stopped) = EVENT_LOOPS.with(Cell::get);

    assert_eq!(
        started, expected as i64,
        "{after} had started {started} event loops rather than the {expected} it should share; \
         commands are opening their own instead of reusing the engine's",
    );

    assert_eq!(
        started - stopped,
        1,
        "{after} left {} event loops running rather than the one the engine keeps",
        started - stopped,
    );
}

async fn assert_no_event_loops_left(expected: usize, after: &str) {
    let (started, stopped) = settled_event_loops().await;

    assert_eq!(
        started, expected as i64,
        "{after} had started {started} event loops rather than {expected}; \
         the counter is not measuring what it is meant to",
    );

    assert_eq!(
        started,
        stopped,
        "{after} left {} event loops running; each one still holds a swarm, its \
         connections to the maker and a database handle",
        started - stopped,
    );
}

async fn wait_for_driver_snapshot(
    handle: &SwapDriverHandle,
    condition: impl Fn(&[SwapDriverSnapshot]) -> bool,
    expected: &str,
) -> Vec<SwapDriverSnapshot> {
    let deadline = crate::wallet::now_secs() + SHUTDOWN_TIMEOUT.as_secs();

    loop {
        let snapshot = handle
            .snapshot()
            .await
            .expect("the swap-driver actor should return its snapshot");
        if condition(&snapshot) {
            return snapshot;
        }
        assert!(
            crate::wallet::now_secs() < deadline,
            "the driver registry never reached {expected}; its last snapshot was {snapshot:?}",
        );
        swap_p2p::timer::sleep(Duration::from_millis(10)).await;
    }
}

async fn quote_until_cancelled(
    maker: MakerMultiaddr,
    ready: oneshot::Sender<()>,
    mut cancellation: DriverCancellation,
) -> anyhow::Result<DriverExit> {
    crate::swap::fetch_quote(&maker, &TestEmitter)
        .await
        .context("The registered driver could not fetch its quote")?;
    ready
        .send(())
        .map_err(|_| anyhow::anyhow!("The browser test stopped waiting for a registered driver"))?;
    cancellation
        .signalled()
        .await
        .context("The swap-driver actor dropped a registered cancellation sender")?;

    Ok(DriverExit::Cancelled)
}

const COMMAND_TIMEOUT: Duration = Duration::from_secs(30);
const CONCURRENT_SWAP_TIMEOUT: Duration = Duration::from_secs(600);

async fn send_engine_command(command: Command, what: &str) {
    let request_id = uuid::Uuid::new_v4().to_string();
    crate::engine::submit(CommandRequest {
        request_id: request_id.clone(),
        command,
    })
    .unwrap_or_else(|error| panic!("could not submit {what}: {error:#}"));

    let deadline = crate::wallet::now_secs() + COMMAND_TIMEOUT.as_secs();
    loop {
        let completion = COMMAND_COMPLETIONS.with(|slot| slot.borrow_mut().remove(&request_id));
        if let Some(error) = completion {
            if let Some(error) = error {
                panic!("{what} failed: {error}");
            }
            return;
        }

        assert!(
            crate::wallet::now_secs() < deadline,
            "the engine never completed {what} ({request_id})"
        );
        swap_p2p::timer::sleep(Duration::from_millis(10)).await;
    }
}

async fn wait_for_maker_quote() {
    let deadline = crate::wallet::now_secs() + COMMAND_TIMEOUT.as_secs();
    while !MAKER_QUOTED.with(Cell::get) {
        assert!(
            crate::wallet::now_secs() < deadline,
            "the subscribed maker never emitted a quote"
        );
        swap_p2p::timer::sleep(Duration::from_millis(10)).await;
    }
}

async fn start_product_swap(setup: &Setup) -> uuid::Uuid {
    let before = DRIVER_TRANSITIONS.with(|slot| slot.borrow().len());
    send_engine_command(
        Command::StartSwap {
            maker: vec![setup.maker.clone()],
            monero_nodes: setup.monero_nodes.clone(),
            btc_sats: setup.btc_sats,
            monero_receive_address: setup.monero_receive_address.clone(),
            bitcoin_refund_address: None,
        },
        "start swap",
    )
    .await;

    let started = DRIVER_TRANSITIONS.with(|slot| {
        slot.borrow()[before..]
            .iter()
            .filter(|transition| {
                transition.kind == SwapDriverKind::Start
                    && transition.transition == SwapDriverTransitionKind::Started
            })
            .map(|transition| transition.swap_id.clone())
            .collect::<Vec<_>>()
    });
    assert_eq!(
        started.len(),
        1,
        "one StartSwap command should push one actor-assigned identity, got {started:?}"
    );

    uuid::Uuid::parse_str(&started[0]).expect("the actor should emit a UUID swap identity")
}

async fn product_driver_snapshot() -> Vec<SwapDriverSnapshot> {
    DRIVER_SNAPSHOT.with(|slot| slot.borrow_mut().take());
    send_engine_command(Command::ListSwapDrivers, "list swap drivers").await;
    DRIVER_SNAPSHOT
        .with(|slot| slot.borrow_mut().take())
        .expect("ListSwapDrivers completed without emitting its snapshot")
}

fn assert_no_product_driver_failed() {
    DRIVER_TRANSITIONS.with(|slot| {
        for transition in slot.borrow().iter() {
            if let SwapDriverTransitionKind::Failed { error } = &transition.transition {
                panic!("swap driver {} failed: {error}", transition.swap_id);
            }
        }
    });
}

async fn wait_for_product_snapshot(
    condition: impl Fn(&[SwapDriverSnapshot]) -> bool,
    expected: &str,
) -> Vec<SwapDriverSnapshot> {
    let deadline = crate::wallet::now_secs() + CONCURRENT_SWAP_TIMEOUT.as_secs();
    loop {
        assert_no_product_driver_failed();
        let snapshot = product_driver_snapshot().await;
        if condition(&snapshot) {
            return snapshot;
        }
        assert!(
            crate::wallet::now_secs() < deadline,
            "the product driver registry never reached {expected}; its last snapshot was \
             {snapshot:?}"
        );
        swap_p2p::timer::sleep(Duration::from_millis(100)).await;
    }
}

async fn wait_for_swap_milestone(swap_id: uuid::Uuid, expected: &'static str) {
    let deadline = crate::wallet::now_secs() + CONCURRENT_SWAP_TIMEOUT.as_secs();
    while !seen_swap(swap_id, expected) {
        assert_no_product_driver_failed();
        assert!(
            crate::wallet::now_secs() < deadline,
            "swap {swap_id} never reached {expected}; it reported {:?}",
            SWAP_MILESTONES.with(|slot| slot.borrow().get(&swap_id).cloned())
        );
        swap_p2p::timer::sleep(Duration::from_millis(100)).await;
    }
}

fn swap_progress_count(swap_id: uuid::Uuid) -> usize {
    SWAP_PROGRESS_COUNTS.with(|slot| {
        slot.borrow()
            .get(&swap_id)
            .copied()
            .unwrap_or_else(|| panic!("swap {swap_id} has not reported any progress"))
    })
}

async fn wait_for_swap_progress(swap_id: uuid::Uuid) -> usize {
    let deadline = crate::wallet::now_secs() + CONCURRENT_SWAP_TIMEOUT.as_secs();
    loop {
        assert_no_product_driver_failed();
        let count = SWAP_PROGRESS_COUNTS.with(|slot| slot.borrow().get(&swap_id).copied());
        if let Some(count) = count {
            return count;
        }
        assert!(
            crate::wallet::now_secs() < deadline,
            "swap {swap_id} never reported progress"
        );
        swap_p2p::timer::sleep(Duration::from_millis(100)).await;
    }
}

async fn wait_for_progress_after(swap_id: uuid::Uuid, previous: usize, what: &str) {
    let deadline = crate::wallet::now_secs() + CONCURRENT_SWAP_TIMEOUT.as_secs();
    while swap_progress_count(swap_id) <= previous {
        assert_no_product_driver_failed();
        assert!(
            crate::wallet::now_secs() < deadline,
            "swap {swap_id} made no progress after {what}"
        );
        swap_p2p::timer::sleep(Duration::from_millis(100)).await;
    }
}

async fn wait_for_driver_transition(swap_id: uuid::Uuid, expected: SwapDriverTransitionKind) {
    let deadline = crate::wallet::now_secs() + CONCURRENT_SWAP_TIMEOUT.as_secs();
    loop {
        assert_no_product_driver_failed();
        let reached = DRIVER_TRANSITIONS.with(|slot| {
            slot.borrow().iter().any(|transition| {
                transition.swap_id == swap_id.to_string() && transition.transition == expected
            })
        });
        if reached {
            return;
        }
        assert!(
            crate::wallet::now_secs() < deadline,
            "swap {swap_id} never reported {expected:?}"
        );
        swap_p2p::timer::sleep(Duration::from_millis(100)).await;
    }
}

#[derive(Clone, Copy)]
struct TestEmitter;

impl Emitter for TestEmitter {
    fn emit(&self, event: EngineEvent) {
        match &event {
            EngineEvent::CliLog(log) => {
                record_routes(&log.buffer);
                count_event_loops(&log.buffer);
                web_sys::console::log_1(&log.buffer.trim_end().into());
            }
            EngineEvent::WalletReady(ready) => {
                WALLET_ADDRESS.with(|slot| slot.borrow_mut().replace(ready.address.clone()));
                WALLET_MNEMONIC.with(|slot| slot.borrow_mut().replace(ready.mnemonic.clone()));
            }
            EngineEvent::BitcoinWalletStatus(status) => {
                CONFIRMED_SATS.with(|slot| *slot.borrow_mut() = status.confirmed_sats);
            }
            EngineEvent::MakerQuote { .. } => MAKER_QUOTED.with(|slot| slot.set(true)),
            EngineEvent::SwapDrivers(snapshot) => {
                DRIVER_SNAPSHOT.with(|slot| slot.borrow_mut().replace(snapshot.clone()));
            }
            EngineEvent::SwapDriverTransition(transition) => {
                DRIVER_TRANSITIONS.with(|slot| slot.borrow_mut().push(transition.clone()));
            }
            EngineEvent::CommandDone {
                request_id, error, ..
            } => {
                COMMAND_COMPLETIONS.with(|slot| {
                    slot.borrow_mut().insert(request_id.clone(), error.clone());
                });
            }
            EngineEvent::SwapStart(request) => answer_swap_start(request),
            EngineEvent::LockBitcoinApproval(approval) if approval.answer.is_none() => {
                answer_approval(approval)
            }
            _ => {}
        }

        if !matches!(event, EngineEvent::CliLog(_)) {
            if let Ok(json) = serde_json::to_string(&event) {
                web_sys::console::log_1(&json.as_str().into());
            }
        }
    }
}

impl swap_bob::EventLoopEmitter for TestEmitter {
    fn emit_peer_connection_change(
        &self,
        peer_id: libp2p::PeerId,
        change: swap_p2p::observe::ConnectionChange,
    ) {
        crate::channel::emit_peer_connection_change(self, peer_id, change);
    }

    fn emit_quotes_progress(
        &self,
        peers: Vec<(
            libp2p::PeerId,
            swap_p2p::protocols::quotes_cached::QuoteStatus,
        )>,
    ) {
        crate::channel::emit_quotes_progress(self, peers);
    }
}

#[async_trait::async_trait]
impl swap_bob::progress::SwapProgressEmitter for TestEmitter {
    fn emit_swap_progress_event(
        &self,
        swap_id: uuid::Uuid,
        event: swap_bob::progress::TauriSwapProgressEvent,
    ) {
        SWAP_PROGRESS_COUNTS.with(|slot| {
            slot.borrow_mut()
                .entry(swap_id)
                .and_modify(|count| *count += 1)
                .or_insert(1);
        });
        if let Some(milestone) = milestone(&event) {
            record(milestone);
            record_swap(swap_id, milestone);
        }

        self.emit(EngineEvent::SwapProgress(
            swap_bob::progress::TauriSwapProgressEventWrapper { swap_id, event },
        ));
    }

    async fn request_bitcoin_approval(
        &self,
        details: swap_bob::progress::LockBitcoinDetails,
        timeout_secs: u64,
    ) -> anyhow::Result<bool> {
        crate::channel::await_bitcoin_approval(self, details, timeout_secs).await
    }
}

fn milestone(event: &swap_bob::progress::TauriSwapProgressEvent) -> Option<&'static str> {
    use swap_bob::progress::HermesProgressKind;
    use swap_bob::progress::TauriSwapProgressEvent::*;

    Some(match event {
        BtcLockTxInMempool { .. } => "btc_locked",
        VerifyingXmrLockTx { .. } => "xmr_lock_verifying",
        XmrLockTxInMempool { .. } => "xmr_locked",
        InflightEncSig { p2p_sent: true, .. } => "encsig_sent",
        InflightEncSig {
            p2p_sent: false,
            hermes: HermesProgressKind::Published | HermesProgressKind::Confirmed,
        } => "encsig_hermes",
        XmrRedeemPublished { .. } => "xmr_redeem_published",
        XmrRedeemed { .. } => "xmr_redeemed",
        CancelTimelockExpired => "cancel_timelock_expired",
        BtcCancelPublished { .. } => "btc_cancel_published",
        BtcCancelled { .. } => "btc_cancelled",
        BtcRefundPublished { .. } => "btc_refund_published",
        BtcRefunded { .. } => "btc_refunded",
        _ => return None,
    })
}

const ROUTES: [(&str, &str); 4] = [
    (
        "Identified Monero lock transaction candidate during block scanning",
        "xmr_lock_scanned",
    ),
    (
        "Received Monero transfer proof from Alice",
        "xmr_lock_from_transfer_proof",
    ),
    (
        "Published encrypted signature via Hermes",
        "hermes_published",
    ),
    ("hermes: constructed", "hermes_constructed"),
];

fn record_routes(log: &str) {
    for (line, milestone) in ROUTES {
        if log.contains(line) {
            record(milestone);
        }
    }
}

fn record(milestone: &'static str) {
    MILESTONES.with(|slot| slot.borrow_mut().push(milestone));
    web_sys::console::log_1(&format!("milestone: {milestone}").as_str().into());
}

fn record_swap(swap_id: uuid::Uuid, milestone: &'static str) {
    SWAP_MILESTONES.with(|slot| {
        slot.borrow_mut()
            .entry(swap_id)
            .or_default()
            .push(milestone);
    });
    web_sys::console::log_1(
        &format!("swap milestone: {swap_id} {milestone}")
            .as_str()
            .into(),
    );
}

fn seen_swap(swap_id: uuid::Uuid, milestone: &str) -> bool {
    SWAP_MILESTONES.with(|slot| {
        slot.borrow()
            .get(&swap_id)
            .is_some_and(|seen| seen.iter().any(|candidate| *candidate == milestone))
    })
}

fn seen(milestone: &str) -> bool {
    MILESTONES.with(|slot| slot.borrow().iter().any(|seen| *seen == milestone))
}

fn position(milestone: &str) -> usize {
    MILESTONES
        .with(|slot| slot.borrow().iter().position(|seen| *seen == milestone))
        .unwrap_or_else(|| panic!("the swap never reported {milestone}"))
}

fn expectations(
    disabled: swap_bob::DisabledProtocols,
    maker_hermes: bool,
    outcome: Outcome,
) -> (Vec<&'static str>, Vec<&'static str>) {
    if outcome == Outcome::Rejected {
        return (Vec::new(), vec!["btc_locked", "approval_requested"]);
    }

    if outcome == Outcome::Denied {
        return (
            vec!["approval_requested", "approval_denied"],
            vec![
                "btc_locked",
                "btc_locked_before_request",
                "btc_locked_before_answer",
                "approval_granted",
            ],
        );
    }

    let mut required = vec!["approval_requested", "approval_granted", "btc_locked"];
    let mut forbidden = vec!["btc_locked_before_request", "btc_locked_before_answer"];

    if outcome == Outcome::Refunded {
        required.extend([
            "cancel_timelock_expired",
            "btc_cancel_published",
            "btc_cancelled",
            "btc_refund_published",
            "btc_refunded",
        ]);
        forbidden.extend(["xmr_redeem_published", "xmr_redeemed"]);

        return (required, forbidden);
    }

    required.extend([
        "xmr_lock_verifying",
        "xmr_locked",
        "xmr_redeem_published",
        "xmr_redeemed",
    ]);

    if disabled.transfer_proof {
        required.push("xmr_lock_scanned");
        forbidden.push("xmr_lock_from_transfer_proof");
    }

    if disabled.encrypted_signature {
        required.push("encsig_hermes");
        forbidden.push("encsig_sent");
    } else if !maker_hermes {
        required.push("encsig_sent");
    }

    if !maker_hermes {
        forbidden.extend(["hermes_published", "encsig_hermes", "hermes_constructed"]);
    }

    (required, forbidden)
}

#[wasm_bindgen_test]
#[ignore = "requires Docker-controlled browser swap harness"]
async fn browser_swap() {
    console_error_panic_hook::set_once();

    control("GET", "storage-ready", "").await;

    crate::tracing_bridge::install(TestEmitter).expect("the log bridge should install");

    let setup: Setup = serde_json::from_str(&control("GET", "setup", "").await)
        .expect("the native side should describe its environment");

    OUTCOME.with(|slot| slot.set(Some(setup.outcome)));
    crate::engine::start(TestEmitter);
    let drivers = crate::engine::swap_driver_handle()
        .expect("starting the engine should install its swap-driver actor");

    survives_a_black_hole(&setup.blackhole_url).await;

    let replacement = drivers
        .begin_wallet_replacement()
        .await
        .expect("an empty driver registry should admit the initial wallet");
    crate::wallet::init(
        None,
        false,
        [setup.esplora_url.clone()],
        crate::channel::SyncServerUrls::default(),
        Network::Regtest,
        5,
        replacement,
        &TestEmitter,
    )
    .await
    .expect("the wallet should come up against the harness' electrs");

    let address = WALLET_ADDRESS
        .with(|slot| slot.borrow().clone())
        .expect("the wallet should have reported an address");

    control("POST", "fund", &address).await;

    confirmed_at_least(setup.funding_sats, "the funding transaction").await;

    let mnemonic = WALLET_MNEMONIC
        .with(|slot| slot.borrow().clone())
        .expect("the wallet should have reported its mnemonic");
    crate::wallet::remove_current_cache_entry()
        .await
        .expect("delete the IndexedDB wallet cache entry");
    let replacement = drivers
        .begin_wallet_replacement()
        .await
        .expect("an empty driver registry should admit the wallet rescan");
    crate::wallet::init(
        Some(mnemonic),
        false,
        [setup.esplora_url.clone()],
        crate::channel::SyncServerUrls::default(),
        Network::Regtest,
        5,
        replacement,
        &TestEmitter,
    )
    .await
    .expect("the wallet should rescan after its cache entry is deleted");
    confirmed_at_least(setup.funding_sats, "the rescanned funding transaction").await;

    let quotes = (0..QUOTES).map(|_| crate::swap::fetch_quote(&setup.maker, &TestEmitter));
    for quote in futures::future::join_all(quotes).await {
        quote.expect("the maker should quote");
    }

    assert_one_event_loop(1, &format!("{QUOTES} quotes"));

    crate::swap::forget_session();
    assert_no_event_loops_left(1, "letting go of the session").await;

    let (first_ready, first_started) = oneshot::channel();
    let first_maker = setup.maker.clone();
    let first = drivers
        .start(move |_, cancellation| quote_until_cancelled(first_maker, first_ready, cancellation))
        .await
        .expect("the first quote driver should register");
    let error = drivers
        .start(|_, _| async { panic!("a rejected initiation must not run") })
        .await
        .expect_err("a second initiation should be rejected");
    assert!(error.to_string().contains("Cannot start a second swap"));
    let (second_ready, second_started) = oneshot::channel();
    let second_maker = setup.maker.clone();
    let resumed_id = uuid::Uuid::new_v4();
    let second = drivers
        .resume(resumed_id, move |_, cancellation| {
            quote_until_cancelled(second_maker, second_ready, cancellation)
        })
        .await
        .expect("a resumed quote driver should register alongside an initiation");
    assert_eq!(second.swap_id, resumed_id);
    futures::future::try_join(first_started, second_started)
        .await
        .expect("both registered drivers should acquire the shared session");

    assert_one_event_loop(2, "two registered drivers");
    let together = drivers
        .snapshot()
        .await
        .expect("the actor should report both registered drivers");
    assert_eq!(together.len(), 2);
    assert!(
        together
            .iter()
            .any(|entry| entry.swap_id == first.swap_id.to_string())
    );
    assert!(
        together
            .iter()
            .any(|entry| entry.swap_id == second.swap_id.to_string())
    );

    drivers
        .cancel(first.swap_id)
        .await
        .expect("the first registered driver should accept cancellation");
    let remaining = wait_for_driver_snapshot(
        &drivers,
        |snapshot| snapshot.len() == 1 && snapshot[0].swap_id == second.swap_id.to_string(),
        "only the uncancelled driver",
    )
    .await;
    assert_eq!(remaining[0].phase, SwapDriverPhase::Running);
    assert_eq!(remaining[0].kind, SwapDriverKind::Resume);

    drivers
        .cancel(second.swap_id)
        .await
        .expect("the second registered driver should accept cancellation");
    wait_for_driver_snapshot(
        &drivers,
        |snapshot| snapshot.is_empty(),
        "an empty registry",
    )
    .await;

    crate::swap::forget_session();
    assert_no_event_loops_left(2, "cancelling both registered drivers").await;

    control("POST", "starting", "").await;

    let disabled = swap_bob::DisabledProtocols {
        transfer_proof: setup.disabled_transfer_proof,
        encrypted_signature: setup.disabled_encrypted_signature,
    };

    if setup.outcome == Outcome::Concurrent {
        run_concurrent_browser_swaps(&setup).await;
        return;
    }

    let result = crate::swap::start(
        &setup.maker,
        setup.btc_sats,
        &setup.monero_nodes,
        &setup.monero_receive_address,
        disabled,
        &TestEmitter,
    )
    .await;

    if setup.outcome == Outcome::Rejected {
        let error = result.expect_err("the maker should have turned this swap down");
        let error = format!("{error:#}");

        for expected in REJECTION {
            assert!(
                error.contains(expected),
                "the swap failed with {error:?}, which does not say {expected:?} — \
                 a run that failed for some other reason is not a rejection",
            );
        }
    } else {
        result.expect("the swap should run to a terminal state");
    }

    if setup.outcome == Outcome::Refunded {
        let refunded = setup.funding_sats - setup.btc_sats / 10;

        confirmed_at_least(refunded, "the refunded Bitcoin").await;
    }

    if setup.outcome == Outcome::Denied {
        confirmed_at_least(setup.funding_sats, "the Bitcoin the denial kept").await;
    }

    let (required, forbidden) = expectations(disabled, setup.maker_hermes, setup.outcome);

    for milestone in required {
        assert!(
            seen(milestone),
            "the swap finished without reaching {milestone}; it reported {:?}",
            MILESTONES.with(|slot| slot.borrow().clone())
        );
    }

    for milestone in forbidden {
        assert!(
            !seen(milestone),
            "the swap reached {milestone}, which a {:?} run with {disabled:?} against a maker \
             {} should have made impossible; it reported {:?}",
            setup.outcome,
            if setup.maker_hermes {
                "funding Hermes"
            } else {
                "funding no Hermes"
            },
            MILESTONES.with(|slot| slot.borrow().clone())
        );
    }

    if seen("btc_locked") {
        for (before, after) in APPROVAL_ORDER {
            assert!(
                position(before) < position(after),
                "the swap reported {after} before {before}; the Bitcoin lock has to wait for the \
                 approval rather than race it. It reported {:?}",
                MILESTONES.with(|slot| slot.borrow().clone())
            );
        }
    }

    assert_one_event_loop(3, "the swap");

    crate::swap::forget_session();
    assert_no_event_loops_left(3, "letting go of the session after the swap").await;
}

async fn run_concurrent_browser_swaps(setup: &Setup) {
    send_engine_command(
        Command::SubscribeMaker {
            maker: vec![setup.maker.clone()],
            quote_url: None,
        },
        "subscribe maker",
    )
    .await;
    wait_for_maker_quote().await;

    let first = start_product_swap(setup).await;
    wait_for_swap_milestone(first, "btc_locked").await;

    let second = start_product_swap(setup).await;
    assert_ne!(first, second, "two StartSwap commands reused one swap ID");

    let together = wait_for_product_snapshot(
        |snapshot| {
            snapshot.len() == 2
                && snapshot
                    .iter()
                    .all(|driver| driver.phase == SwapDriverPhase::Running)
                && snapshot
                    .iter()
                    .any(|driver| driver.swap_id == first.to_string())
                && snapshot
                    .iter()
                    .any(|driver| driver.swap_id == second.to_string())
        },
        "both newly-started drivers",
    )
    .await;
    assert!(
        together
            .iter()
            .all(|driver| driver.kind == SwapDriverKind::Start)
    );

    wait_for_swap_progress(second).await;
    assert_one_event_loop(3, "two product swap drivers");

    send_engine_command(
        Command::CancelSwap {
            swap_id: first.to_string(),
            disable_auto_resume: false,
        },
        "cancel the first swap",
    )
    .await;
    wait_for_driver_transition(first, SwapDriverTransitionKind::Cancelled).await;

    let remaining = wait_for_product_snapshot(
        |snapshot| {
            snapshot.len() == 1
                && snapshot[0].swap_id == second.to_string()
                && snapshot[0].phase == SwapDriverPhase::Running
        },
        "only the uncancelled product driver",
    )
    .await;
    assert_eq!(remaining[0].kind, SwapDriverKind::Start);

    let second_after_cancel = swap_progress_count(second);
    wait_for_progress_after(
        second,
        second_after_cancel,
        "the other driver was cancelled",
    )
    .await;
    wait_for_swap_milestone(second, "btc_locked").await;
    assert_one_event_loop(3, "addressed cancellation of one product driver");

    let first_before_resume = swap_progress_count(first);
    send_engine_command(
        Command::ResumeSwap {
            swap_id: first.to_string(),
            monero_nodes: setup.monero_nodes.clone(),
        },
        "resume the cancelled swap",
    )
    .await;
    let resumed_together = wait_for_product_snapshot(
        |snapshot| {
            snapshot.len() == 2
                && snapshot.iter().any(|driver| {
                    driver.swap_id == first.to_string()
                        && driver.kind == SwapDriverKind::Resume
                        && driver.phase == SwapDriverPhase::Running
                })
                && snapshot.iter().any(|driver| {
                    driver.swap_id == second.to_string()
                        && driver.kind == SwapDriverKind::Start
                        && driver.phase == SwapDriverPhase::Running
                })
        },
        "the resumed and uninterrupted drivers together",
    )
    .await;
    assert_eq!(resumed_together.len(), 2);
    wait_for_progress_after(first, first_before_resume, "its explicit resume").await;
    assert_one_event_loop(3, "resuming one product driver");

    wait_for_swap_milestone(first, "xmr_redeemed").await;
    wait_for_swap_milestone(second, "xmr_redeemed").await;
    wait_for_driver_transition(first, SwapDriverTransitionKind::Completed).await;
    wait_for_driver_transition(second, SwapDriverTransitionKind::Completed).await;
    wait_for_product_snapshot(|snapshot| snapshot.is_empty(), "both completed drivers").await;

    for swap_id in [first, second] {
        let milestones = SWAP_MILESTONES.with(|slot| {
            slot.borrow()
                .get(&swap_id)
                .cloned()
                .unwrap_or_else(|| panic!("swap {swap_id} reported no milestones"))
        });
        let approval = milestones
            .iter()
            .position(|milestone| *milestone == "approval_granted")
            .unwrap_or_else(|| panic!("swap {swap_id} was never approved"));
        let locked = milestones
            .iter()
            .position(|milestone| *milestone == "btc_locked")
            .unwrap_or_else(|| panic!("swap {swap_id} never locked Bitcoin"));
        assert!(
            approval < locked,
            "swap {swap_id} locked Bitcoin before approval; it reported {milestones:?}"
        );
    }

    assert_one_event_loop(3, "both concurrent product swaps completed");
    crate::swap::forget_session();
    assert_no_event_loops_left(3, "letting go of the concurrent session").await;
}

const PROBE_DEADLINE: Duration = Duration::from_secs(5);

const ABORT_PATIENCE: Duration = Duration::from_secs(10);

#[derive(Debug, Deserialize)]
struct BlackHole {
    requested: usize,
    closed: usize,
}

async fn survives_a_black_hole(url: &str) {
    let client = moksha_esplora_balancer::Balancer::new([url.to_string()])
        .expect("a client should build for any URL")
        .with_request_deadline(PROBE_DEADLINE);

    let started = js_sys::Date::now();

    let error = client
        .tip_height()
        .await
        .expect_err("an endpoint that never sends headers must not answer");

    let elapsed = Duration::from_millis((js_sys::Date::now() - started).max(0.0) as u64);

    assert!(
        error.any_attempt_timed_out(),
        "the black hole produced {error:?}, which is not a timeout — a stalled backend reported \
         as anything else is how a network problem becomes a wrong answer",
    );

    assert!(
        elapsed < 2 * PROBE_DEADLINE,
        "the black hole was given {PROBE_DEADLINE:?} and took {elapsed:?}",
    );

    let deadline = js_sys::Date::now() + ABORT_PATIENCE.as_millis() as f64;

    loop {
        let seen: BlackHole = serde_json::from_str(&control("GET", "blackhole", "").await)
            .expect("the native side should report what its black hole saw");

        assert!(
            seen.requested > 0,
            "the black hole was never asked anything, so nothing above was a timeout on a real \
             request",
        );

        if seen.closed > 0 {
            web_sys::console::log_1(
                &"black hole: the browser closed the connection, so dropping the future cancels \
                  the fetch"
                    .into(),
            );
            return;
        }

        assert!(
            js_sys::Date::now() < deadline,
            "the black hole still has the connection open {ABORT_PATIENCE:?} after this side \
             stopped waiting for it, so dropping the future did not cancel the fetch",
        );

        swap_p2p::timer::sleep(Duration::from_millis(500)).await;
    }
}

async fn confirmed_at_least(expected_sats: u64, what: &str) {
    let deadline = crate::wallet::now_secs() + FUNDING_TIMEOUT.as_secs();

    loop {
        crate::wallet::full_scan(&TestEmitter)
            .await
            .expect("a rescan should succeed");

        let confirmed = CONFIRMED_SATS.with(|slot| *slot.borrow());

        if confirmed >= expected_sats {
            return;
        }

        assert!(
            crate::wallet::now_secs() < deadline,
            "{what} did not reach {expected_sats} confirmed sats within {}s; \
             the wallet holds {confirmed}",
            FUNDING_TIMEOUT.as_secs()
        );

        swap_p2p::timer::sleep(Duration::from_secs(2)).await;
    }
}

async fn control(method: &str, route: &str, body: &str) -> String {
    let url = format!("{CONTROL_URL}/{route}");

    let options = RequestInit::new();
    options.set_method(method);
    if method != "GET" {
        options.set_body(&JsValue::from_str(body));
    }

    let request = Request::new_with_str_and_init(&url, &options)
        .unwrap_or_else(|e| panic!("could not build a request to {url}: {e:?}"));
    request
        .headers()
        .set("Content-Type", "text/plain")
        .expect("headers should be settable");

    let scope: web_sys::WorkerGlobalScope = js_sys::global().unchecked_into();
    let response = wasm_bindgen_futures::JsFuture::from(scope.fetch_with_request(&request))
        .await
        .unwrap_or_else(|e| panic!("{url} did not answer: {e:?} — is the native harness running?"))
        .dyn_into::<Response>()
        .expect("fetch should return a Response");

    assert!(
        response.ok(),
        "{url} answered with HTTP {}",
        response.status()
    );

    let text = wasm_bindgen_futures::JsFuture::from(
        response.text().expect("a Response should have a body"),
    )
    .await
    .unwrap_or_else(|e| panic!("could not read the body of {url}: {e:?}"));

    text.as_string().expect("the body should be text")
}
