use super::*;
use futures::task::{Context as TaskContext, Poll, Waker};
use moksha_protocol::{CaptchaChallenge, CaptchaFinished, CaptchaResolution, EngineEvent};
use std::borrow::Cow;
use std::cell::RefCell;
use std::collections::VecDeque;
use std::io;
use std::pin::Pin;
use std::rc::Rc;
use wasm_bindgen::prelude::wasm_bindgen;

#[derive(Debug, PartialEq, Eq)]
enum RecordedCaptchaEvent {
    Challenge {
        request_id: String,
        required: bool,
        other_methods_running: bool,
    },
    Finished {
        request_id: String,
        resolution: CaptchaResolution,
    },
}

#[derive(Clone, Default)]
struct RecordingEmitter {
    events: Rc<RefCell<Vec<RecordedCaptchaEvent>>>,
    maker_addresses: Rc<RefCell<Vec<String>>>,
    response: Option<String>,
}

impl RecordingEmitter {
    fn answering(response: &str) -> Self {
        Self {
            events: Default::default(),
            maker_addresses: Default::default(),
            response: Some(response.to_owned()),
        }
    }
}

impl Emitter for RecordingEmitter {
    fn emit(&self, event: EngineEvent) {
        if let EngineEvent::CaptchaChallenge(CaptchaChallenge {
            request_id,
            maker_address,
            required,
            other_methods_running,
            ..
        }) = event
        {
            self.maker_addresses.borrow_mut().push(maker_address);
            self.events
                .borrow_mut()
                .push(RecordedCaptchaEvent::Challenge {
                    request_id: request_id.clone(),
                    required,
                    other_methods_running,
                });
            if let Some(response) = self.response.clone() {
                crate::captcha::resolve_captcha(&request_id, Some(response))
                    .expect("the test response should resolve the challenge");
            }
            return;
        }

        if let EngineEvent::CaptchaFinished(CaptchaFinished {
            request_id,
            resolution,
        }) = event
        {
            self.events
                .borrow_mut()
                .push(RecordedCaptchaEvent::Finished {
                    request_id,
                    resolution,
                });
        }
    }
}

#[derive(Clone, Default)]
struct RecordingLogEmitter(std::sync::Arc<std::sync::Mutex<Vec<String>>>);

impl RecordingLogEmitter {
    fn buffers(&self) -> Vec<String> {
        self.0
            .lock()
            .expect("the recorded logs should be readable")
            .clone()
    }

    fn messages(&self, target: &str) -> Vec<String> {
        self.buffers()
            .iter()
            .filter_map(|buffer| serde_json::from_str::<serde_json::Value>(buffer).ok())
            .filter(|record| record["target"] == target)
            .filter_map(|record| record["fields"]["message"].as_str().map(str::to_owned))
            .collect()
    }
}

impl Emitter for RecordingLogEmitter {
    fn emit(&self, event: EngineEvent) {
        if let EngineEvent::CliLog(log) = event {
            self.0
                .lock()
                .expect("the recorded logs should be writable")
                .push(log.buffer);
        }
    }
}

#[derive(Default)]
struct ScriptedConnection {
    incoming: VecDeque<u8>,
    written: Vec<u8>,
    closed: bool,
    waker: Option<Waker>,
}

impl ScriptedConnection {
    fn offered(timeout_secs: u64) -> Self {
        Self::offering(offer(timeout_secs, None))
    }

    fn offering(offer: serde_json::Value) -> Self {
        let mut connection = Self::default();
        connection.push(offer);
        connection
    }

    fn push(&mut self, message: serde_json::Value) {
        let json = serde_json::to_vec(&message).expect("the test message should serialize");
        self.incoming.extend(
            u32::try_from(json.len())
                .expect("the test message should fit")
                .to_be_bytes(),
        );
        self.incoming.extend(json);
        if let Some(waker) = self.waker.take() {
            waker.wake();
        }
    }

    fn authorize(&mut self, lease: &str, connection: &str) {
        self.push(serde_json::json!({
            "type": "authorized",
            "request_id": GUARD_REQUEST_ID,
            "lease": lease,
            "connection": connection,
        }));
    }

    fn reject(&mut self, reason: &str) {
        self.push(serde_json::json!({
            "type": "rejected",
            "request_id": GUARD_REQUEST_ID,
            "reason": reason,
        }));
    }

    fn decline(&mut self, method: &str, reason: &str) {
        self.push(serde_json::json!({
            "type": "method_declined",
            "request_id": GUARD_REQUEST_ID,
            "method": method,
            "reason": reason,
        }));
    }
}

impl futures::AsyncRead for ScriptedConnection {
    fn poll_read(
        mut self: Pin<&mut Self>,
        context: &mut TaskContext<'_>,
        buffer: &mut [u8],
    ) -> Poll<io::Result<usize>> {
        if self.incoming.is_empty() && self.closed {
            return Poll::Ready(Ok(0));
        }
        if self.incoming.is_empty() {
            self.waker = Some(context.waker().clone());
            return Poll::Pending;
        }

        let length = buffer.len().min(self.incoming.len());
        for byte in buffer.iter_mut().take(length) {
            *byte = self
                .incoming
                .pop_front()
                .expect("the scripted byte count should be exact");
        }
        Poll::Ready(Ok(length))
    }
}

impl futures::AsyncWrite for ScriptedConnection {
    fn poll_write(
        mut self: Pin<&mut Self>,
        _context: &mut TaskContext<'_>,
        buffer: &[u8],
    ) -> Poll<io::Result<usize>> {
        self.written.extend_from_slice(buffer);
        Poll::Ready(Ok(buffer.len()))
    }

    fn poll_flush(self: Pin<&mut Self>, _context: &mut TaskContext<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }

    fn poll_close(self: Pin<&mut Self>, _context: &mut TaskContext<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }
}

#[derive(Clone)]
struct SharedConnection(Rc<RefCell<ScriptedConnection>>);

impl SharedConnection {
    fn new(connection: ScriptedConnection) -> Self {
        Self(Rc::new(RefCell::new(connection)))
    }

    fn types(&self) -> Vec<String> {
        control_types(&self.0.borrow())
    }
}

impl futures::AsyncRead for SharedConnection {
    fn poll_read(
        self: Pin<&mut Self>,
        context: &mut TaskContext<'_>,
        buffer: &mut [u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut *self.0.borrow_mut()).poll_read(context, buffer)
    }
}

impl futures::AsyncWrite for SharedConnection {
    fn poll_write(
        self: Pin<&mut Self>,
        context: &mut TaskContext<'_>,
        buffer: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut *self.0.borrow_mut()).poll_write(context, buffer)
    }

    fn poll_flush(self: Pin<&mut Self>, context: &mut TaskContext<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut *self.0.borrow_mut()).poll_flush(context)
    }

    fn poll_close(self: Pin<&mut Self>, context: &mut TaskContext<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut *self.0.borrow_mut()).poll_close(context)
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn guarded_paths_and_maker_addresses_parse_strictly() {
    let paths = [
        ("/", false),
        (CAPTCHA_PATH, true),
        ("/captcha-protected/v1", false),
        ("/captcha-protected0", false),
    ];
    for (path, guarded) in paths {
        let mut address = Multiaddr::empty();
        address.push(Protocol::Wss(Cow::Borrowed(path)));
        assert_eq!(is_captcha_guarded(&address), guarded, "{path}");
    }

    let maker_peer = "12D3KooWAX3BiUknQQpSKAEN4NQWnz6ikD1JSEnRidcn1NaUm6Vd";
    let parse = |address: &str| address.parse::<Multiaddr>().unwrap();
    let relay = parse(&format!(
        "/dns4/relay.example/tcp/443/x-parity-wss/%2Fcaptcha-protected/p2p/12D3KooWGRvf7qVQDrNR5nfYD6rKrbgeTi9x8RrbdxbmsPvxL4mw/p2p-circuit/p2p/{maker_peer}"
    ));
    let first = parse(
        "/dns4/one.example/tcp/443/wss/p2p/12D3KooWGRvf7qVQDrNR5nfYD6rKrbgeTi9x8RrbdxbmsPvxL4mw",
    );
    let second = parse(
        "/dns4/two.example/tcp/443/wss/p2p/12D3KooWMc39w7bZz4RLmJKuUiK9YkbKoEHACZWcL71XNns5dPuD",
    );
    let makers = [
        ("a guarded circuit relay", vec![relay], Some(maker_peer)),
        ("two peer ids", vec![first, second], None),
        ("no address", vec![], None),
    ];
    for (case, addresses, expected) in makers {
        let result = MakerAddress::from_multiaddrs(addresses.clone());
        let Some(expected) = expected else {
            assert!(result.is_err(), "{case}");
            continue;
        };
        let maker = result.unwrap();
        assert_eq!(maker.peer_id.to_string(), expected, "{case}");
        assert_eq!(maker.multiaddrs, addresses, "{case}");
        assert!(is_captcha_guarded(maker.primary()), "{case}");
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn a_fresh_dial_requests_all_methods_and_a_redial_sends_the_lease() {
    let remote_address = guarded_address("dial.example");
    forget_captcha_lease(&remote_address);
    let dial_path = || {
        captcha_dial_address(&remote_address)
            .iter()
            .find_map(|protocol| match protocol {
                Protocol::Wss(path) => Some(path.into_owned()),
                _ => None,
            })
            .expect("the dial address should keep its WebSocket path")
    };

    assert_eq!(dial_path(), CAPTCHA_PATH);
    let EnsureLeaseAction::Solve(solve) =
        captcha_ensure_action(std::slice::from_ref(&remote_address))
    else {
        panic!("expected a new challenge");
    };
    assert_eq!(dial_path(), CAPTCHA_PATH);
    drop(solve);
    remember_captcha_lease(&remote_address, "stored-lease".to_owned()).expect("remember lease");
    assert_eq!(dial_path(), "/captcha-protected?lease=stored-lease");
    forget_captcha_lease(&remote_address);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_first_invalid_lease_rejection_drops_the_lease() {
    moksha_test_storage::install();
    let remote_address = guarded_address("stale.example");
    forget_captcha_lease(&remote_address);
    remember_captcha_lease(&remote_address, "stale-lease".to_owned()).expect("remember lease");
    let emitter = RecordingEmitter::default();
    let mut connection = ScriptedConnection::default();
    connection.reject("invalid_lease");

    complete_captcha_handshake(
        &mut connection,
        &emitter,
        &remote_address,
        &taker(),
        scripted_lease_socket,
    )
    .await
    .expect_err("the rejected lease should fail the dial");

    assert!(matches!(
        captcha_lease_action(&remote_address),
        CaptchaLeaseAction::Missing
    ));
    assert!(emitter.events.borrow().is_empty());
    assert!(connection.written.is_empty());
    forget_captcha_lease(&remote_address);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn the_guard_reports_its_steps_under_its_own_target() {
    moksha_test_storage::install();
    use tracing::instrument::WithSubscriber;
    use tracing_subscriber::prelude::*;

    let remote_address = guarded_address("logged.example");
    forget_captcha_lease(&remote_address);
    remember_captcha_lease(&remote_address, "stored-lease".to_owned())
        .expect("remember the lease of the previous session");
    let emitter = RecordingEmitter::default();
    let logs = RecordingLogEmitter::default();
    let mut connection = ScriptedConnection::default();
    connection.authorize("stored-lease", "accepted");

    let page_logs = logs.clone();
    let layer = tracing_subscriber::fmt::layer()
        .with_writer(swap_bob::logging::LogWriter::new(move |event| {
            page_logs.emit(EngineEvent::CliLog(event))
        }))
        .with_ansi(false)
        .without_time()
        .json();
    complete_captcha_handshake(
        &mut connection,
        &emitter,
        &remote_address,
        &taker(),
        scripted_lease_socket,
    )
    .with_subscriber(tracing_subscriber::registry().with(layer))
    .await
    .expect("the stored lease should admit the dial");

    assert!(
        logs.messages("moksha_p2p::transport")
            .contains(&"The CAPTCHA guard admitted the dial".to_owned()),
        "the guard's records are {:?}",
        logs.buffers()
    );
    assert!(
        !logs
            .buffers()
            .iter()
            .any(|buffer| buffer.contains("stored-lease")),
        "no record may hold the lease: {:?}",
        logs.buffers()
    );

    clear_captcha_lease(&remote_address).await;
}

#[wasm_bindgen(inline_js = r#"
export function breakStorage() {
  globalThis.mokshaExtensionStorage = async () => { throw new Error('storage unavailable'); };
}
"#)]
extern "C" {
    #[wasm_bindgen(js_name = breakStorage)]
    fn break_storage();
}

struct BrokenStorage;

impl BrokenStorage {
    fn install() -> Self {
        break_storage();
        Self
    }
}

impl Drop for BrokenStorage {
    fn drop(&mut self) {
        moksha_test_storage::restore();
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_challenge_longer_than_the_window_is_refused_before_anything_is_sent() {
    let emitter = RecordingEmitter::answering("single-use-token");
    let mut connection = ScriptedConnection::offering(offer(MAX_CAPTCHA_TIMEOUT_SECS + 1, Some(MAKER_PEER)));

    let remote_address = guarded_address("too-long.example");

    let error = solve_offer(&remote_address, &mut connection, &emitter)
    .await
    .expect_err("a challenge we cannot hold open should be refused");

    assert!(
        format!("{error:#}").contains("longer than the supported"),
        "unexpected error: {error:#}"
    );
    assert!(emitter.events.borrow().is_empty());
    assert!(connection.written.is_empty());
    forget_captcha_lease(&remote_address);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_dial_after_a_restart_sends_the_stored_lease() {
    moksha_test_storage::install();
    let remote_address = guarded_address("restarted.example");
    forget_captcha_lease(&remote_address);
    let cache_key = captcha_lease_cache_key(&captcha_lease_scope(&remote_address));
    moksha_store::cache::put(&cache_key, "stored-lease")
        .await
        .expect("store the lease of the previous session");

    hydrate_captcha_leases(std::slice::from_ref(&remote_address))
        .await
        .expect("hydrate the stored lease");

    assert!(captcha_dial_address(&remote_address)
        .iter()
        .any(|protocol| matches!(
            protocol,
            Protocol::Wss(path) if path == "/captcha-protected?lease=stored-lease"
        )));
    clear_captcha_lease(&remote_address).await;
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_first_authorization_stores_its_lease_without_a_captcha() {
    moksha_test_storage::install();
    for lease_socket in [false, true] {
        let remote_address = guarded_address(&format!("credit-{lease_socket}.example"));
        forget_captcha_lease(&remote_address);
        let emitter = RecordingEmitter::default();
        let mut connection = ScriptedConnection::default();
        connection.authorize("credit-lease", "accepted");

        if lease_socket {
            solve_offer(&remote_address, &mut connection, &emitter)
                .await
                .expect("the authorization should give the lease socket a lease");
        } else {
            remember_captcha_lease(&remote_address, "previous-lease".to_owned())
                .expect("remember lease");
            complete_captcha_handshake(
                &mut connection,
                &emitter,
                &remote_address,
                &taker(),
                scripted_lease_socket,
            )
            .await
            .expect("the authorization should resume the dial");
        }

        assert_lease(&remote_address, "credit-lease");
        assert!(emitter.events.borrow().is_empty());
        assert!(connection.written.is_empty());
        forget_captcha_lease(&remote_address);
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn an_unreadable_lease_store_fails_only_the_dial() {
    let remote_address = guarded_address("unreadable.example");
    forget_captcha_lease(&remote_address);
    let emitter = RecordingEmitter::answering("unused-token");
    let mut connection = ScriptedConnection::offered(120);

    let error = {
        let _storage = BrokenStorage::install();
        complete_captcha_handshake(
            &mut connection,
            &emitter,
            &remote_address,
            &taker(),
            scripted_lease_socket,
        )
        .await
        .expect_err("a dial without a readable lease must fail")
    };

    assert!(
        format!("{error:#}").contains("Could not load the maker's CAPTCHA reconnect lease"),
        "unexpected error: {error:#}"
    );
    assert!(emitter.events.borrow().is_empty());
    assert!(connection.written.is_empty());
    forget_captcha_lease(&remote_address);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn the_swarm_dial_cancels_an_offer_and_shows_the_captcha_on_its_own_socket() {
    moksha_test_storage::install();
    let remote_address = guarded_address("shown.example");
    clear_captcha_lease(&remote_address).await;
    let emitter = RecordingEmitter::answering("captcha-token");
    let mut captcha_socket = ScriptedConnection::offered(120);
    captcha_socket.authorize("solved-lease", "accepted");
    script_lease_socket(&remote_address, captcha_socket);
    let mut first = ScriptedConnection::offering(offer(120, Some(MAKER_PEER)));

    let error = without_waiting(complete_captcha_handshake(
        &mut first,
        &emitter,
        &remote_address,
        &taker(),
        scripted_lease_socket,
    ))
    .await
    .expect_err("a dial without a lease must fail");
    assert!(format!("{error:#}").contains("has no CAPTCHA reconnect lease"));
    assert_eq!(control_types(&first), ["cancel"]);

    until("the verified CAPTCHA", || {
        emitter.events.borrow().len() == 2
    })
    .await;
    assert!(matches!(
        emitter.events.borrow().as_slice(),
        [
            RecordedCaptchaEvent::Challenge {
                required: false,
                ..
            },
            RecordedCaptchaEvent::Finished {
                resolution: CaptchaResolution::Verified,
                ..
            },
        ]
    ));
    assert_lease(&remote_address, "solved-lease");

    let mut second = ScriptedConnection::default();
    second.authorize("solved-lease", "accepted");
    complete_captcha_handshake(
        &mut second,
        &emitter,
        &remote_address,
        &taker(),
        scripted_lease_socket,
    )
    .await
    .expect("the next dial should be authorized by its lease");
    assert!(second.written.is_empty());
    assert_eq!(challenges(&emitter).len(), 1);
    forget_captcha_lease(&remote_address);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn an_open_captcha_is_reused_and_an_unsolved_one_never_blocks_a_dial() {
    moksha_test_storage::install();
    let remote_address = guarded_address("unsolved.example");
    clear_captcha_lease(&remote_address).await;
    let emitter = RecordingEmitter::default();
    script_lease_socket(&remote_address, ScriptedConnection::offered(120));

    redial_without_lease(&emitter, &remote_address).await;
    until("the CAPTCHA", || challenges(&emitter).len() == 1).await;
    redial_without_lease(&emitter, &remote_address).await;
    redial_without_lease(&emitter, &remote_address).await;
    assert_eq!(challenges(&emitter).len(), 1);
    assert!(!has_scripted_socket(&remote_address));

    let request_id = challenges(&emitter).remove(0);
    crate::captcha::resolve_captcha(&request_id, None).expect("close the CAPTCHA");
    until("the closed CAPTCHA", || {
        matches!(
            captcha_lease_action(&remote_address),
            CaptchaLeaseAction::Missing
        )
    })
    .await;
    script_lease_socket(&remote_address, ScriptedConnection::offered(120));
    redial_without_lease(&emitter, &remote_address).await;
    until("the next CAPTCHA", || challenges(&emitter).len() == 2).await;
    let request_id = challenges(&emitter).remove(1);
    crate::captcha::resolve_captcha(&request_id, None).expect("close the CAPTCHA");
    until("the second closed CAPTCHA", || {
        matches!(
            captcha_lease_action(&remote_address),
            CaptchaLeaseAction::Missing
        )
    })
    .await;
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn only_one_captcha_is_open_across_guards() {
    moksha_test_storage::install();
    let first = guarded_address("first-guard.example");
    let second = guarded_address("second-guard.example");
    clear_captcha_lease(&first).await;
    clear_captcha_lease(&second).await;
    let emitter = RecordingEmitter::default();
    script_lease_socket(&first, ScriptedConnection::offered(120));

    redial_without_lease(&emitter, &first).await;
    until("the first CAPTCHA", || challenges(&emitter).len() == 1).await;
    script_lease_socket(&second, ScriptedConnection::offered(120));
    redial_without_lease(&emitter, &second).await;
    redial_without_lease(&emitter, &second).await;
    assert_eq!(challenges(&emitter).len(), 1);
    assert!(!has_scripted_socket(&first));
    assert!(has_scripted_socket(&second));

    let request_id = challenges(&emitter).remove(0);
    crate::captcha::resolve_captcha(&request_id, None).expect("close the first CAPTCHA");
    until("the closed CAPTCHA", || {
        matches!(captcha_lease_action(&first), CaptchaLeaseAction::Missing)
    })
    .await;
    redial_without_lease(&emitter, &second).await;
    until("the second CAPTCHA", || challenges(&emitter).len() == 2).await;
    assert!(!has_scripted_socket(&first));
    assert!(!has_scripted_socket(&second));

    let request_id = challenges(&emitter).remove(1);
    crate::captcha::resolve_captcha(&request_id, None).expect("close the second CAPTCHA");
    until("the second closed CAPTCHA", || {
        matches!(captcha_lease_action(&second), CaptchaLeaseAction::Missing)
    })
    .await;
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_gate_cancels_silently_while_ensure_lease_solves() {
    let remote_address = guarded_address("solving.example");
    let maker = MakerAddress::new(remote_address.clone()).expect("maker address");
    forget_captcha_lease(&remote_address);
    let EnsureLeaseAction::Solve(solve) = captcha_ensure_action(&maker.multiaddrs) else {
        panic!("the first caller should own the solve")
    };
    let emitter = RecordingEmitter::answering("unused-token");
    let mut connection = ScriptedConnection::offered(120);

    complete_captcha_handshake(
        &mut connection,
        &emitter,
        &remote_address,
        &taker(),
        scripted_lease_socket,
    )
    .await
    .expect_err("the swarm dial must fail while another socket solves");

    assert!(emitter.events.borrow().is_empty());
    assert_eq!(control_types(&connection), ["cancel"]);
    drop(solve);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn ensure_lease_returns_without_a_socket_when_a_lease_is_available() {
    let remote_address = guarded_address("available.example");
    let maker = MakerAddress::new(remote_address.clone()).expect("maker address");
    forget_captcha_lease(&remote_address);
    remember_captcha_lease(&remote_address, "available-lease".to_owned()).expect("remember lease");

    ensure_lease(&maker, &taker(), true, &RecordingEmitter::default())
        .await
        .expect("the available lease should avoid opening a socket");

    assert!(matches!(
        captcha_lease_action(&remote_address),
        CaptchaLeaseAction::Resume(lease) if lease == "available-lease"
    ));
    forget_captcha_lease(&remote_address);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn ensure_lease_shares_one_scripted_solve_and_keeps_required() {
    moksha_test_storage::install();
    let remote_address = guarded_address("shared.example");
    let maker = MakerAddress::new(remote_address.clone()).expect("maker address");
    forget_captcha_lease(&remote_address);
    let EnsureLeaseAction::Solve(solve) = captcha_ensure_action(&maker.multiaddrs) else {
        panic!("the first caller should own the solve")
    };
    let EnsureLeaseAction::Wait(waiter) = captcha_ensure_action(&maker.multiaddrs) else {
        panic!("the second caller should wait for the same solve")
    };
    let emitter = RecordingEmitter::answering("single-use-token");
    let mut connection = ScriptedConnection::offered(120);
    connection.authorize("shared-lease", "accepted");

    let mut attempt = Box::pin(complete_captcha_solve(
        &mut connection,
        &emitter,
        solve,
        proof(&remote_address),
        false,
    ));
    assert!(futures::poll!(attempt.as_mut()).is_pending());
    assert_lease(&remote_address, "shared-lease");
    assert!(matches!(
        emitter.events.borrow().last(),
        Some(RecordedCaptchaEvent::Finished {
            resolution: CaptchaResolution::Verified,
            ..
        })
    ));
    attempt.await.expect("the solve should authorize");
    assert_eq!(
        emitter.maker_addresses.borrow().as_slice(),
        [remote_address.to_string()]
    );
    assert_eq!(
        waiter.await.expect("the waiter should finish").unwrap(),
        Some("shared-lease".to_owned())
    );
    assert!(matches!(
        emitter.events.borrow().as_slice(),
        [
            RecordedCaptchaEvent::Challenge {
                required: false,
                ..
            },
            RecordedCaptchaEvent::Finished {
                resolution: CaptchaResolution::Verified,
                ..
            },
        ]
    ));
    assert_eq!(control_types(&connection), ["submit_captcha"]);
    assert_lease(&remote_address, "shared-lease");
    forget_captcha_lease(&remote_address);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn submitting_a_token_does_not_restart_the_challenge_deadline() {
    let emitter = RecordingEmitter::default();
    let mut connection = ScriptedConnection::offered(1);
    let (remote_address, solve) = solve_for("late-answer.example");
    let mut handshake = Box::pin(complete_captcha_solve(
        &mut connection,
        &emitter,
        solve,
        proof(&remote_address),
        true,
    ));
    assert!(futures::poll!(handshake.as_mut()).is_pending());
    let request_id = match emitter.events.borrow().as_slice() {
        [RecordedCaptchaEvent::Challenge { request_id, .. }] => request_id.clone(),
        _ => panic!("the guard should have opened one challenge"),
    };
    swap_p2p::timer::sleep(Duration::from_millis(600)).await;
    crate::captcha::resolve_captcha(&request_id, Some("late-token".to_owned()))
        .expect("the answer is within the challenge window");
    let error = swap_p2p::timer::timeout(Duration::from_millis(800), handshake)
        .await
        .expect("verification must use the remaining window, not a fresh second")
        .expect_err("the silent guard should time out");
    assert!(format!("{error:#}").contains("did not finish CAPTCHA verification in time"));
    assert!(matches!(
        emitter.events.borrow().last(),
        Some(RecordedCaptchaEvent::Finished {
            resolution: CaptchaResolution::Failed(_),
            ..
        })
    ));
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn closing_the_only_running_method_cancels_the_challenge() {
    let (remote_address, solve) = solve_for("cancelled.example");
    let emitter = RecordingEmitter::default();
    let mut connection = ScriptedConnection::offered(120);
    let mut handshake = Box::pin(complete_captcha_solve(
        &mut connection,
        &emitter,
        solve,
        proof(&remote_address),
        true,
    ));
    assert!(futures::poll!(handshake.as_mut()).is_pending());
    crate::captcha::resolve_captcha(&challenges(&emitter)[0], None).expect("cancel challenge");
    let error = handshake
        .await
        .expect_err("a cancelled connection must not proceed");
    assert!(error.is::<CaptchaCancelled>());
    assert_eq!(control_types(&connection), ["cancel"]);
    assert!(matches!(
        emitter.events.borrow().last(),
        Some(RecordedCaptchaEvent::Finished {
            resolution: CaptchaResolution::Cancelled,
            ..
        })
    ));
    forget_captcha_lease(&remote_address);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn closing_the_captcha_keeps_the_other_methods_running() {
    let (remote_address, solve) = solve_for("closed-early.example");
    let emitter = RecordingEmitter::default();
    let connection = SharedConnection::new(ScriptedConnection::offering(offer(
        120,
        Some(MAKER_PEER),
    )));
    let mut socket = connection.clone();
    let mut handshake = Box::pin(complete_captcha_solve(
        &mut socket,
        &emitter,
        solve,
        proof(&remote_address),
        true,
    ));
    assert!(futures::poll!(handshake.as_mut()).is_pending());
    crate::captcha::resolve_captcha(&challenges(&emitter)[0], None).expect("close the CAPTCHA");
    assert!(futures::poll!(handshake.as_mut()).is_pending());
    assert_eq!(connection.types(), ["submit_peer_signature"]);
    assert!(matches!(
        emitter.events.borrow().last(),
        Some(RecordedCaptchaEvent::Finished {
            resolution: CaptchaResolution::Cancelled,
            ..
        })
    ));

    connection
        .0
        .borrow_mut()
        .decline("peer_signature", "not_trusted");
    let error = handshake
        .await
        .expect_err("nothing admits the wallet after the CAPTCHA was closed");
    assert!(error.is::<CaptchaCancelled>());
    assert_eq!(connection.types(), ["submit_peer_signature", "cancel"]);
    forget_captcha_lease(&remote_address);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn the_captcha_is_announced_as_the_only_method_when_the_others_end() {
    let (remote_address, solve) = solve_for("alone.example");
    let emitter = RecordingEmitter::default();
    let connection = SharedConnection::new(ScriptedConnection::offering(offer(120, Some(MAKER_PEER))));
    let mut socket = connection.clone();
    let mut handshake = Box::pin(complete_captcha_solve(
        &mut socket,
        &emitter,
        solve,
        proof(&remote_address),
        true,
    ));
    assert!(futures::poll!(handshake.as_mut()).is_pending());
    let request_id = challenges(&emitter)[0].clone();
    connection
        .0
        .borrow_mut()
        .decline("peer_signature", "not_trusted");
    assert!(futures::poll!(handshake.as_mut()).is_pending());

    assert_eq!(
        *emitter.events.borrow(),
        [true, false].map(|other_methods_running| RecordedCaptchaEvent::Challenge {
            request_id: request_id.clone(),
            required: true,
            other_methods_running,
        })
    );
    drop(handshake);
    forget_captcha_lease(&remote_address);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn dropped_solve_finishes_the_page_challenge() {
    let (remote_address, solve) = solve_for("dropped.example");
    let emitter = RecordingEmitter::default();
    let mut connection = ScriptedConnection::offered(120);
    let mut handshake = Box::pin(complete_captcha_solve(
        &mut connection,
        &emitter,
        solve,
        proof(&remote_address),
        true,
    ));

    assert!(futures::poll!(handshake.as_mut()).is_pending());
    assert!(matches!(
        emitter.events.borrow().as_slice(),
        [RecordedCaptchaEvent::Challenge { required: true, .. }]
    ));
    drop(handshake);

    assert!(matches!(
        emitter.events.borrow().as_slice(),
        [
            RecordedCaptchaEvent::Challenge {
                request_id: challenge_id,
                required: true,
                ..
            },
            RecordedCaptchaEvent::Finished {
                request_id,
                resolution: CaptchaResolution::Cancelled,
            },
        ] if challenge_id == request_id
    ));
    forget_captcha_lease(&remote_address);
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn protocol_fixtures_match_the_guard() {
    let fixtures: serde_json::Value =
        serde_json::from_str(include_str!("../../tests/fixtures/captcha-control.json")).unwrap();
    let messages = [
        ClientControl::SubmitCaptcha {
            request_id: "request-id".to_owned(),
            token: "captcha-token".to_owned(),
        },
        ClientControl::Cancel {
            request_id: "request-id".to_owned(),
        },
        ClientControl::SubmitPeerSignature {
            request_id: "request-id".to_owned(),
            proof: PeerSignature {
                public_key: "public-key".to_owned(),
                signature: "signature".to_owned(),
            },
        },
    ]
    .map(|message| serde_json::to_value(message).unwrap());
    assert_eq!(
        messages.as_slice(),
        fixtures["client"].as_array().unwrap().as_slice()
    );
    for value in fixtures["server"].as_array().unwrap() {
        assert!(
            serde_json::from_value::<ServerControl>(value.clone()).is_ok(),
            "{value}"
        );
    }
    for value in fixtures["invalid_server"].as_array().unwrap() {
        assert!(serde_json::from_value::<ServerControl>(value.clone()).is_err());
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn authorization_retains_the_lease_for_both_backend_outcomes() {
    moksha_test_storage::install();
    for resume in [false, true] {
        for outcome in ["accepted", "backend_unavailable"] {
            let remote_address = guarded_address(&format!("{resume}-{outcome}.example"));
            let emitter = RecordingEmitter::answering("captcha-token");
            let (lease, mut connection) = if resume {
                ("existing-lease", ScriptedConnection::default())
            } else {
                ("new-lease", ScriptedConnection::offered(120))
            };
            connection.authorize(lease, outcome);
            let result = if resume {
                forget_captcha_lease(&remote_address);
                remember_captcha_lease(&remote_address, lease.to_owned()).expect("remember lease");
                complete_captcha_handshake(
                    &mut connection,
                    &emitter,
                    &remote_address,
                    &taker(),
                    scripted_lease_socket,
                )
                .await
            } else {
                solve_offer(&remote_address, &mut connection, &emitter).await
            };

            assert_eq!(result.is_ok(), outcome == "accepted");
            assert_lease(&remote_address, lease);
            let expected: &[&str] = if resume { &[] } else { &["submit_captcha"] };
            assert_eq!(control_types(&connection), expected);
            forget_captcha_lease(&remote_address);
        }
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_refused_lease_notifies_its_scope() {
    moksha_test_storage::install();
    let remote_address = guarded_address("refused.example");
    forget_captcha_lease(&remote_address);
    remember_captcha_lease(&remote_address, "expired-lease".to_owned()).expect("remember lease");
    let mut refusals = captcha_refusal_receivers(std::slice::from_ref(&remote_address)).remove(0);

    finish_captcha_resume(
        &remote_address,
        CaptchaOutcome::Rejected {
            reason: RejectionReason::InvalidLease,
        },
    )
    .await
    .expect_err("the invalid lease should fail");

    refusals
        .changed()
        .await
        .expect("the refusal notification should remain open");
    assert!(matches!(
        captcha_lease_action(&remote_address),
        CaptchaLeaseAction::Missing
    ));
    forget_captcha_lease(&remote_address);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn relay_paths_share_one_captcha_lease() {
    let first: Multiaddr = "/dns4/guard.example/tcp/443/x-parity-wss/%2Frelay1"
        .parse()
        .expect("first relay address");
    let second: Multiaddr = "/dns4/guard.example/tcp/443/x-parity-wss/%2Frelay2"
        .parse()
        .expect("second relay address");
    forget_captcha_lease(&first);
    remember_captcha_lease(&first, "shared-lease".to_owned()).expect("remember lease");

    assert!(matches!(
        captcha_lease_action(&second),
        CaptchaLeaseAction::Resume(lease) if lease == "shared-lease"
    ));
    forget_captcha_lease(&second);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn browser_tests_captcha_lease_survives_memory_reset() {
    moksha_test_storage::install();
    let remote_address = guarded_address(&format!("{}.example", Uuid::new_v4()));
    let maker = MakerAddress::new(remote_address.clone()).expect("maker address");
    discard_captcha_lease(&remote_address)
        .await
        .expect("clear persisted lease");
    forget_captcha_lease(&remote_address);

    let EnsureLeaseAction::Solve(solve) = captcha_ensure_action(&maker.multiaddrs) else {
        panic!("the first caller should own the solve")
    };
    solve
        .authorize("persisted-lease".to_owned())
        .expect("authorize lease")
        .await;

    forget_captcha_lease(&remote_address);
    hydrate_captcha_leases(std::slice::from_ref(&remote_address))
        .await
        .expect("hydrate persisted lease");
    assert!(matches!(
        captcha_lease_action(&remote_address),
        CaptchaLeaseAction::Resume(lease) if lease == "persisted-lease"
    ));

    discard_captcha_lease(&remote_address)
        .await
        .expect("remove persisted lease");
    forget_captcha_lease(&remote_address);
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn peer_signature_vector_matches_the_guard() {
    let vector: serde_json::Value = serde_json::from_str(include_str!(
        "../../tests/fixtures/peer-signature-vector.json"
    ))
    .unwrap();
    let mut secret = data_encoding::HEXLOWER
        .decode(
            vector["ed25519_secret_key_hex"]
                .as_str()
                .unwrap()
                .as_bytes(),
        )
        .unwrap();
    let keypair = identity::Keypair::ed25519_from_bytes(&mut secret).unwrap();
    let nonce: [u8; 32] = BASE64URL_NOPAD
        .decode(vector["nonce"].as_str().unwrap().as_bytes())
        .unwrap()
        .try_into()
        .unwrap();
    let payload = peer_signature_payload(
        &vector["maker_peer_id"].as_str().unwrap().parse().unwrap(),
        vector["request_id"].as_str().unwrap(),
        &nonce,
        vector["expires_at"].as_u64().unwrap(),
    )
    .unwrap();

    assert_eq!(
        data_encoding::HEXLOWER.encode(&payload),
        vector["payload_hex"].as_str().unwrap()
    );
    assert_eq!(
        BASE64URL_NOPAD.encode(&keypair.public().encode_protobuf()),
        vector["public_key"].as_str().unwrap()
    );
    assert_eq!(
        BASE64URL_NOPAD.encode(&keypair.sign(&payload).unwrap()),
        vector["signature"].as_str().unwrap()
    );
    assert_eq!(
        keypair.public().to_peer_id().to_string(),
        vector["peer_id"].as_str().unwrap()
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_peer_signature_admits_while_the_captcha_is_shown() {
    moksha_test_storage::install();
    let remote_address = guarded_address("trusted.example");
    let emitter = RecordingEmitter::default();
    let mut connection = ScriptedConnection::offering(offer(120, Some(MAKER_PEER)));
    connection.authorize("trusted-lease", "accepted");

    solve_offer(&remote_address, &mut connection, &emitter)
        .await
        .expect("the trusted wallet should be admitted");

    assert!(matches!(
        emitter.events.borrow().as_slice(),
        [
            RecordedCaptchaEvent::Challenge { required: true, .. },
            RecordedCaptchaEvent::Finished {
                resolution: CaptchaResolution::Verified,
                ..
            },
        ]
    ));
    let controls = written_controls(&connection);
    assert_eq!(controls.len(), 1);
    assert_eq!(controls[0]["type"], "submit_peer_signature");
    assert_eq!(controls[0]["request_id"], GUARD_REQUEST_ID);
    assert_peer_signature(&controls[0]);
    assert_lease(&remote_address, "trusted-lease");
    forget_captcha_lease(&remote_address);
}

fn assert_peer_signature(signature: &serde_json::Value) {
    let public_key = identity::PublicKey::try_decode_protobuf(
        &BASE64URL_NOPAD
            .decode(signature["public_key"].as_str().unwrap().as_bytes())
            .unwrap(),
    )
    .unwrap();
    assert_eq!(public_key, taker().identity.public());
    let payload = peer_signature_payload(
        &MAKER_PEER.parse().unwrap(),
        GUARD_REQUEST_ID,
        &PEER_NONCE,
        1_767_225_600,
    )
    .unwrap();
    assert!(public_key.verify(
        &payload,
        &BASE64URL_NOPAD
            .decode(signature["signature"].as_str().unwrap().as_bytes())
            .unwrap()
    ));
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_challenge_for_another_maker_is_not_signed() {
    moksha_test_storage::install();
    let remote_address = guarded_address("other-maker.example");
    let emitter = RecordingEmitter::answering("captcha-token");
    let mut connection = ScriptedConnection::offering(offer(120, Some(OTHER_PEER)));
    connection.authorize("solved-lease", "accepted");

    solve_offer(&remote_address, &mut connection, &emitter)
        .await
        .expect("the CAPTCHA should admit the wallet");

    assert_eq!(control_types(&connection), ["submit_captcha"]);
    assert_lease(&remote_address, "solved-lease");
    forget_captcha_lease(&remote_address);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_declined_method_does_not_end_the_others() {
    moksha_test_storage::install();
    let remote_address = guarded_address("declined.example");
    let emitter = RecordingEmitter::answering("captcha-token");
    let mut connection =
        ScriptedConnection::offering(offer(120, Some(MAKER_PEER)));
    connection.decline("peer_signature", "not_trusted");
    connection.authorize("solved-lease", "accepted");

    solve_offer(&remote_address, &mut connection, &emitter)
    .await
    .expect("the CAPTCHA should admit the declined wallet");

    assert_eq!(
        control_types(&connection),
["submit_peer_signature", "submit_captcha"]
    );
    assert!(matches!(
        emitter.events.borrow().as_slice(),
        [
            RecordedCaptchaEvent::Challenge { required: true, .. },
            RecordedCaptchaEvent::Finished {
                resolution: CaptchaResolution::Verified,
                ..
            },
        ]
    ));
    assert_lease(&remote_address, "solved-lease");
    forget_captcha_lease(&remote_address);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_declined_captcha_fails_while_another_method_still_runs() {
    moksha_test_storage::install();
    let remote_address = guarded_address("captcha-declined.example");
    let emitter = RecordingEmitter::answering("captcha-token");
    let mut connection = ScriptedConnection::offering(offer(120, Some(MAKER_PEER)));
    connection.decline("captcha", "invalid_proof");
    connection.authorize("trusted-lease", "accepted");

    solve_offer(&remote_address, &mut connection, &emitter)
        .await
        .expect("the peer signature should admit the wallet");

    assert_eq!(
        control_types(&connection),
        ["submit_peer_signature", "submit_captcha"]
    );
    assert!(matches!(
        emitter.events.borrow().as_slice(),
        [
            RecordedCaptchaEvent::Challenge { .. },
            RecordedCaptchaEvent::Finished {
                resolution: CaptchaResolution::Failed(_),
                ..
            },
        ]
    ));
    assert_lease(&remote_address, "trusted-lease");
    forget_captcha_lease(&remote_address);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn the_last_declined_method_ends_the_attempt() {
    let remote_address = guarded_address("all-declined.example");
    let emitter = RecordingEmitter::answering("captcha-token");
    let mut connection = ScriptedConnection::offering(offer(120, Some(MAKER_PEER)));
    connection.decline("peer_signature", "not_trusted");
    connection.decline("captcha", "invalid_proof");

    let error = solve_offer(&remote_address, &mut connection, &emitter)
        .await
        .expect_err("no method admitted the wallet");

    assert!(format!("{error:#}").contains("declined every verification method"));
    assert!(!error.is::<CaptchaCancelled>());
    assert_eq!(
        control_types(&connection),
        ["submit_peer_signature", "submit_captcha"]
    );
    assert!(matches!(
        captcha_lease_action(&remote_address),
        CaptchaLeaseAction::Missing
    ));
    forget_captcha_lease(&remote_address);
}

const GUARD_REQUEST_ID: &str = "f0e5572d-cde2-42c6-b289-c38d730bbc75";
const PEER_NONCE: [u8; 32] = [9; 32];
const MAKER_PEER: &str = "12D3KooWGxRNSCR5bfpoBARLJJRqpqzYeFZdrP8mmrsEZwEQy4nV";
const OTHER_PEER: &str = "12D3KooWAX3BiUknQQpSKAEN4NQWnz6ikD1JSEnRidcn1NaUm6Vd";

fn offer(timeout_secs: u64, peer_signature: Option<&str>) -> serde_json::Value {
    let mut offer = serde_json::json!({
        "type": "challenge_offer",
        "request_id": GUARD_REQUEST_ID,
        "timeout_secs": timeout_secs,
        "captcha": {"site_key": "site-key"},
    });
    if let Some(maker_peer_id) = peer_signature {
        offer["peer_signature"] = serde_json::json!({
            "maker_peer_id": maker_peer_id,
            "nonce": data_encoding::HEXLOWER.encode(&PEER_NONCE),
            "expires_at": 1_767_225_600u64,
        });
    }
    offer
}

fn taker() -> AdmissionKeys {
    AdmissionKeys {
        identity: identity::Keypair::ed25519_from_bytes([7; 32])
            .expect("the test identity should decode"),
        prove: |_, _| Ok(Vec::new()),
        funds_updates: watch::channel(()).1,
    }
}

fn proof(remote_address: &Multiaddr) -> PeerProof {
    peer_proof(&taker(), remote_address).expect("the guarded address names the maker")
}

fn solve_for(host: &str) -> (Multiaddr, CaptchaSolve) {
    let remote_address = guarded_address(host);
    let maker = MakerAddress::new(remote_address.clone()).expect("maker address");
    forget_captcha_lease(&remote_address);
    let EnsureLeaseAction::Solve(solve) = captcha_ensure_action(&maker.multiaddrs) else {
        panic!("the first caller should own the solve")
    };
    (remote_address, solve)
}

async fn solve_offer(
    remote_address: &Multiaddr,
    connection: &mut ScriptedConnection,
    emitter: &RecordingEmitter,
) -> Result<()> {
    let maker = MakerAddress::new(remote_address.clone()).expect("maker address");
    forget_captcha_lease(remote_address);
    let EnsureLeaseAction::Solve(solve) = captcha_ensure_action(&maker.multiaddrs) else {
        panic!("the first caller should own the solve")
    };
    complete_captcha_solve(connection, emitter, solve, proof(remote_address), true).await
}

fn assert_lease(remote_address: &Multiaddr, expected: &str) {
    assert!(matches!(
        captcha_lease_action(remote_address),
        CaptchaLeaseAction::Resume(lease) if lease == expected
    ));
}

fn written_controls(connection: &ScriptedConnection) -> Vec<serde_json::Value> {
    let mut controls = Vec::new();
    let mut written = connection.written.as_slice();
    while !written.is_empty() {
        let length = u32::from_be_bytes(written[..4].try_into().expect("a length prefix")) as usize;
        controls.push(
            serde_json::from_slice(&written[4..4 + length]).expect("the response should be JSON"),
        );
        written = &written[4 + length..];
    }
    controls
}

fn control_types(connection: &ScriptedConnection) -> Vec<String> {
    written_controls(connection)
        .into_iter()
        .map(|control| control["type"].as_str().unwrap().to_owned())
        .collect()
}

thread_local! {
    static LEASE_SOCKETS: RefCell<HashMap<Multiaddr, ScriptedConnection>> =
        RefCell::new(HashMap::new());
}

fn scripted_lease_socket(address: Multiaddr) -> LocalBoxFuture<'static, Result<LeaseSocket>> {
    async move {
        let socket = LEASE_SOCKETS
            .with(|sockets| sockets.borrow_mut().remove(&address))
            .context("The test scripted no CAPTCHA socket")?;
        Ok(Box::new(socket) as LeaseSocket)
    }
    .boxed_local()
}

fn script_lease_socket(address: &Multiaddr, socket: ScriptedConnection) {
    let previous =
        LEASE_SOCKETS.with(|sockets| sockets.borrow_mut().insert(address.clone(), socket));
    assert!(previous.is_none(), "unused socket for {address}");
}

fn has_scripted_socket(address: &Multiaddr) -> bool {
    LEASE_SOCKETS.with(|sockets| sockets.borrow().contains_key(address))
}

async fn clear_captcha_lease(remote_address: &Multiaddr) {
    let cache_key = captcha_lease_cache_key(&captcha_lease_scope(remote_address));
    moksha_store::cache::remove(&cache_key)
        .await
        .expect("remove the stored lease");
    forget_captcha_lease(remote_address);
}

async fn without_waiting<T>(dial: impl std::future::Future<Output = T>) -> T {
    swap_p2p::timer::timeout(Duration::from_secs(1), dial)
        .await
        .expect("a dial must not wait for the person")
}

async fn redial_without_lease(emitter: &RecordingEmitter, remote_address: &Multiaddr) {
    let mut connection = ScriptedConnection::offered(120);
    without_waiting(complete_captcha_handshake(
        &mut connection,
        emitter,
        remote_address,
        &taker(),
        scripted_lease_socket,
    ))
    .await
    .expect_err("a dial without a lease must fail");
    assert_eq!(control_types(&connection), ["cancel"]);
}

async fn until(what: &str, done: impl Fn() -> bool) {
    for _ in 0..100 {
        if done() {
            return;
        }
        swap_p2p::timer::sleep(Duration::from_millis(5)).await;
    }
    assert!(done(), "{what} did not happen");
}

fn challenges(emitter: &RecordingEmitter) -> Vec<String> {
    emitter
        .events
        .borrow()
        .iter()
        .filter_map(|event| match event {
            RecordedCaptchaEvent::Challenge { request_id, .. } => Some(request_id.clone()),
            _ => None,
        })
        .collect()
}

fn guarded_address(host: &str) -> Multiaddr {
    format!("/dns4/{host}/tcp/443/x-parity-wss/%2Fcaptcha-protected/p2p/{MAKER_PEER}")
        .parse()
        .expect("the test guard address should parse")
}

fn remember_captcha_lease(remote_address: &Multiaddr, lease: String) -> Result<()> {
    validate_captcha_lease(&lease)?;
    let lease_scope = captcha_lease_scope(remote_address);
    CAPTCHA_LEASES.with(|leases| {
        leases
            .borrow_mut()
            .insert(lease_scope, CaptchaLeaseState::Available(lease));
    });
    Ok(())
}

fn funds_offer() -> serde_json::Value {
    let mut challenge = offer(120, Some(MAKER_PEER));
    challenge["utxo_proof"] = serde_json::json!({
        "maker_peer_id": MAKER_PEER,
        "nonce": data_encoding::HEXLOWER.encode(&std::array::from_fn::<_, 32, _>(|i| i as u8)),
        "expires_at": 4_000_000_000u64,
        "min_sats": 150_000,
        "min_confirmations": 0,
        "max_inputs": 10,
    });
    challenge
}

fn sign_funds(
    request: &FundsRequest,
) -> Result<
    Vec<(
        bitcoin::OutPoint,
        bitcoin::TxOut,
        utxo_ownership_proof::OwnershipProof,
    )>,
> {
    use bitcoin::hashes::Hash;
    use bitcoin::{Amount, Network, OutPoint, ScriptBuf, TxOut, Txid, WPubkeyHash};
    assert_eq!(request.min_confirmations, 0);
    let key = bitcoin::secp256k1::SecretKey::from_slice(&[1; 32])?;
    let proof = utxo_ownership_proof::sign(&key, request.challenge(Network::Bitcoin));
    Ok(vec![(
        OutPoint::new(Txid::from_byte_array([0x11; 32]), 0),
        TxOut {
            value: Amount::from_sat(150_000),
            script_pubkey: ScriptBuf::new_p2wpkh(&WPubkeyHash::hash(&proof.public_key.serialize())),
        },
        proof,
    )])
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn utxo_proof_precedes_the_prompt() {
    moksha_test_storage::install();
    let fixtures: serde_json::Value =
        serde_json::from_str(include_str!("../../tests/fixtures/captcha-control.json")).unwrap();
    for (host, first_decline, fallback) in [
        ("trusted-funded.example", None, false),
        ("funded.example", Some("peer_signature"), false),
        ("spent.example", Some("peer_signature"), true),
        ("busy.example", Some("utxo_proof"), true),
    ] {
        let (address, solve) = solve_for(host);
        let mut peer = proof(&address);
        peer.keys.prove = |_, request| sign_funds(request);
        let connection = SharedConnection::new(ScriptedConnection::offering(funds_offer()));
        let mut socket = connection.clone();
        let emitter = RecordingEmitter::answering("captcha-token");
        let mut handshake = Box::pin(complete_captcha_solve(
            &mut socket,
            &emitter,
            solve,
            peer,
            true,
        ));
        assert!(futures::poll!(handshake.as_mut()).is_pending());
        assert_eq!(connection.types(), ["submit_utxo_proof"]);
        let mut submission = written_controls(&connection.0.borrow()).remove(0);
        let signature = submission
            .as_object_mut()
            .unwrap()
            .remove("peer_signature")
            .unwrap();
        assert_peer_signature(&signature);
        assert_eq!(submission, fixtures["bitcoin_funds_vector"]["submission"]);
        assert!(emitter.events.borrow().is_empty());
        if let Some(method) = first_decline {
            let (reason, other, other_reason) = if method == "peer_signature" {
                ("not_trusted", "utxo_proof", "insufficient_funds")
            } else {
                ("unavailable", "peer_signature", "not_trusted")
            };
            connection.0.borrow_mut().decline(method, reason);
            assert!(futures::poll!(handshake.as_mut()).is_pending());
            assert!(emitter.events.borrow().is_empty());
            if fallback {
                connection.0.borrow_mut().decline(other, other_reason);
                assert!(futures::poll!(handshake.as_mut()).is_pending());
                assert_eq!(connection.types(), ["submit_utxo_proof", "submit_captcha"]);
            }
        }
        connection
            .0
            .borrow_mut()
            .authorize("funds-lease", "accepted");
        handshake.await.unwrap();
        assert_eq!(emitter.events.borrow().is_empty(), !fallback);
        assert_eq!(connection.types().len(), if fallback { 2 } else { 1 });
        assert_lease(&address, "funds-lease");
        forget_captcha_lease(&address);
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_deposit_during_peer_verification_skips_the_prompt() {
    moksha_test_storage::install();
    let (address, solve) = solve_for("syncing.example");
    let mut peer = proof(&address);
    let (sync, updates) = watch::channel(());
    peer.keys.funds_updates = updates;
    peer.keys.prove = |_, request| {
        thread_local! {
            static FIRST: std::cell::Cell<bool> = const { std::cell::Cell::new(true) };
        }
        if FIRST.replace(false) {
            Ok(Vec::new())
        } else {
            sign_funds(request)
        }
    };
    let emitter = RecordingEmitter::default();
    let connection = SharedConnection::new(ScriptedConnection::offering(funds_offer()));
    let mut socket = connection.clone();
    let mut handshake = Box::pin(complete_captcha_solve(
        &mut socket,
        &emitter,
        solve,
        peer,
        true,
    ));
    assert!(futures::poll!(handshake.as_mut()).is_pending());
    assert_eq!(connection.types(), ["submit_peer_signature"]);
    sync.send(()).unwrap();
    connection
        .0
        .borrow_mut()
        .decline("peer_signature", "not_trusted");
    assert!(futures::poll!(handshake.as_mut()).is_pending());
    assert_eq!(
        connection.types(),
        ["submit_peer_signature", "submit_utxo_proof"]
    );
    assert!(written_controls(&connection.0.borrow())[1]
        .get("peer_signature")
        .is_none());
    connection
        .0
        .borrow_mut()
        .authorize("funds-lease", "accepted");
    handshake.await.unwrap();
    assert!(emitter.events.borrow().is_empty());
    assert_lease(&address, "funds-lease");
    forget_captcha_lease(&address);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_deposit_can_resolve_an_open_captcha() {
    enum Reply {
        Wait,
        Answer,
        Cancel,
    }
    thread_local! {
        static FUNDED: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    }
    moksha_test_storage::install();
    for (host, declined, reply) in [
        ("deposit.example", false, Reply::Wait),
        ("unseen.example", true, Reply::Wait),
        ("queue.example", false, Reply::Answer),
        ("fallback.example", true, Reply::Answer),
        ("cancel.example", false, Reply::Cancel),
    ] {
        let (address, solve) = solve_for(host);
        let mut peer = proof(&address);
        let (sync, updates) = watch::channel(());
        peer.keys.funds_updates = updates;
        FUNDED.set(false);
        peer.keys.prove = |_, request| {
            if FUNDED.get() {
                sign_funds(request)
            } else {
                Ok(Vec::new())
            }
        };
        let emitter = RecordingEmitter::default();
        let connection = SharedConnection::new(ScriptedConnection::offering(funds_offer()));
        connection
            .0
            .borrow_mut()
            .decline("peer_signature", "not_trusted");
        let mut socket = connection.clone();
        let mut handshake = Box::pin(complete_captcha_solve(
            &mut socket,
            &emitter,
            solve,
            peer,
            false,
        ));
        assert!(futures::poll!(handshake.as_mut()).is_pending());
        let id = challenges(&emitter).remove(0);
        let maker = MakerAddress::new(address.clone()).unwrap();
        let keys = taker();
        let mut waiter = Box::pin(ensure_lease(&maker, &keys, true, &emitter));
        assert!(futures::poll!(waiter.as_mut()).is_pending());
        sync.send(()).unwrap();
        assert!(futures::poll!(handshake.as_mut()).is_pending());
        assert_eq!(connection.types(), ["submit_peer_signature"]);
        FUNDED.set(true);
        sync.send(()).unwrap();
        assert!(futures::poll!(handshake.as_mut()).is_pending());
        sync.send_replace(());
        assert!(futures::poll!(handshake.as_mut()).is_pending());
        assert_eq!(
            connection.types(),
            ["submit_peer_signature", "submit_utxo_proof"]
        );
        if matches!(reply, Reply::Cancel) {
            crate::captcha::resolve_captcha(&id, None).unwrap();
            assert!(handshake.await.unwrap_err().is::<CaptchaCancelled>());
            assert!(waiter.await.unwrap_err().is::<CaptchaCancelled>());
            assert_eq!(connection.types().last().unwrap(), "cancel");
            assert!(matches!(
                captcha_lease_action(&address),
                CaptchaLeaseAction::Missing
            ));
            continue;
        }
        if matches!(reply, Reply::Answer) {
            crate::captcha::resolve_captcha(&id, Some("token".into())).unwrap();
            assert!(futures::poll!(handshake.as_mut()).is_pending());
            assert_eq!(
                connection.types(),
                ["submit_peer_signature", "submit_utxo_proof"]
            );
        }
        if declined {
            connection
                .0
                .borrow_mut()
                .decline("utxo_proof", "invalid_proof");
            assert!(futures::poll!(handshake.as_mut()).is_pending());
            assert_eq!(challenges(&emitter), std::slice::from_ref(&id));
            if matches!(reply, Reply::Wait) {
                crate::captcha::resolve_captcha(&id, Some("token".into())).unwrap();
                assert!(futures::poll!(handshake.as_mut()).is_pending());
            }
            assert_eq!(
                connection.types(),
                [
                    "submit_peer_signature",
                    "submit_utxo_proof",
                    "submit_captcha"
                ]
            );
        }
        connection
            .0
            .borrow_mut()
            .authorize("deposit-lease", "accepted");
        handshake.await.unwrap();
        waiter.await.unwrap();
        if !declined {
            assert_eq!(
                connection.types(),
                ["submit_peer_signature", "submit_utxo_proof"]
            );
        }
        assert_eq!(
            emitter.events.borrow().last(),
            Some(&RecordedCaptchaEvent::Finished {
                request_id: id,
                resolution: CaptchaResolution::Verified,
            })
        );
        assert_lease(&address, "deposit-lease");
        forget_captcha_lease(&address);
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn no_eligible_coins_goes_straight_to_captcha_after_peer_decline() {
    moksha_test_storage::install();
    let address = guarded_address("empty.example");
    let mut connection = ScriptedConnection::offering(funds_offer());
    connection.decline("peer_signature", "not_trusted");
    connection.authorize("captcha-lease", "accepted");
    solve_offer(
        &address,
        &mut connection,
        &RecordingEmitter::answering("token"),
    )
    .await
    .unwrap();
    assert_eq!(
        control_types(&connection),
        ["submit_peer_signature", "submit_captcha"]
    );
    forget_captcha_lease(&address);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_funds_only_offer_needs_no_peer_signature() {
    moksha_test_storage::install();
    let (address, solve) = solve_for("funds-only.example");
    let mut peer = proof(&address);
    peer.keys.prove = |_, request| sign_funds(request);
    let mut offer = funds_offer();
    offer.as_object_mut().unwrap().remove("peer_signature");
    let mut connection = ScriptedConnection::offering(offer);
    connection.authorize("funds-lease", "accepted");
    let emitter = RecordingEmitter::default();
    complete_captcha_solve(&mut connection, &emitter, solve, peer, true)
        .await
        .unwrap();
    assert_eq!(control_types(&connection), ["submit_utxo_proof"]);
    assert!(written_controls(&connection)[0]
        .get("peer_signature")
        .is_none());
    assert!(emitter.events.borrow().is_empty());
    assert_lease(&address, "funds-lease");
    forget_captcha_lease(&address);
}
