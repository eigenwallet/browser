use super::*;
use crate::channel::{CaptchaChallenge, CaptchaFinished, CaptchaResolution, EngineEvent};
use futures::task::{Context as TaskContext, Poll};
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
    },
    Finished {
        request_id: String,
        resolution: CaptchaResolution,
    },
}

#[derive(Clone, Default)]
struct RecordingEmitter {
    events: Rc<RefCell<Vec<RecordedCaptchaEvent>>>,
    response: Option<String>,
}

impl RecordingEmitter {
    fn answering(response: &str) -> Self {
        Self {
            events: Default::default(),
            response: Some(response.to_owned()),
        }
    }
}

impl Emitter for RecordingEmitter {
    fn emit(&self, event: EngineEvent) {
        if let EngineEvent::CaptchaChallenge(CaptchaChallenge {
            request_id,
            required,
            ..
        }) = event
        {
            self.events
                .borrow_mut()
                .push(RecordedCaptchaEvent::Challenge {
                    request_id: request_id.clone(),
                    required,
                });
            if let Some(response) = self.response.clone() {
                crate::channel::resolve_captcha(&request_id, Some(response))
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

struct ScriptedConnection {
    incoming: VecDeque<u8>,
    written: Vec<u8>,
}

impl ScriptedConnection {
    fn challenged(timeout_secs: u64) -> Self {
        let json = serde_json::to_vec(&serde_json::json!({
            "type": "challenge_prompt",
            "request_id": "f0e5572d-cde2-42c6-b289-c38d730bbc75",
            "site_key": "site-key",
            "timeout_secs": timeout_secs,
        }))
        .expect("the test challenge should serialize");
        let mut incoming = VecDeque::from(
            u32::try_from(json.len())
                .expect("the test challenge should fit")
                .to_be_bytes()
                .to_vec(),
        );
        incoming.extend(json);
        Self {
            incoming,
            written: Vec::new(),
        }
    }

    fn authorize(&mut self, lease: &str, connection: &str) {
        let json = serde_json::to_vec(&serde_json::json!({
            "type": "authorized",
            "request_id": "f0e5572d-cde2-42c6-b289-c38d730bbc75",
            "lease": lease,
            "connection": connection,
        }))
        .expect("the test authorization should serialize");
        self.incoming.extend(
            u32::try_from(json.len())
                .expect("the test authorization should fit")
                .to_be_bytes(),
        );
        self.incoming.extend(json);
    }
}

impl futures::AsyncRead for ScriptedConnection {
    fn poll_read(
        mut self: Pin<&mut Self>,
        _context: &mut TaskContext<'_>,
        buffer: &mut [u8],
    ) -> Poll<io::Result<usize>> {
        if self.incoming.is_empty() {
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

#[wasm_bindgen_test::wasm_bindgen_test]
fn only_the_dedicated_websocket_path_is_guarded() {
    let mut root = Multiaddr::empty();
    root.push(Protocol::Wss(Cow::Borrowed("/")));
    let mut guarded = Multiaddr::empty();
    guarded.push(Protocol::Wss(Cow::Borrowed(CAPTCHA_PATH)));
    assert!(!is_captcha_guarded(&root));
    assert!(is_captcha_guarded(&guarded));
    for path in ["/captcha-protected/v1", "/captcha-protected0"] {
        let mut near_match = Multiaddr::empty();
        near_match.push(Protocol::Wss(Cow::Borrowed(path)));
        assert!(!is_captcha_guarded(&near_match));
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn maker_address_accepts_a_guarded_circuit_relay() {
    let maker_peer = "12D3KooWAX3BiUknQQpSKAEN4NQWnz6ikD1JSEnRidcn1NaUm6Vd";
    let address: Multiaddr = format!(
        "/dns4/relay.example/tcp/443/x-parity-wss/%2Fcaptcha-protected/p2p/12D3KooWGRvf7qVQDrNR5nfYD6rKrbgeTi9x8RrbdxbmsPvxL4mw/p2p-circuit/p2p/{maker_peer}"
    )
    .parse()
    .unwrap();

    let maker = MakerAddress::new(address.clone()).unwrap();

    assert_eq!(maker.peer_id.to_string(), maker_peer);
    assert_eq!(maker.multiaddrs, vec![address.clone()]);
    assert!(is_captcha_guarded(maker.primary()));
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn maker_address_set_requires_one_peer_id() {
    let first: Multiaddr =
        "/dns4/one.example/tcp/443/wss/p2p/12D3KooWGRvf7qVQDrNR5nfYD6rKrbgeTi9x8RrbdxbmsPvxL4mw"
            .parse()
            .unwrap();
    let second: Multiaddr =
        "/dns4/two.example/tcp/443/wss/p2p/12D3KooWMc39w7bZz4RLmJKuUiK9YkbKoEHACZWcL71XNns5dPuD"
            .parse()
            .unwrap();

    assert!(MakerAddress::from_multiaddrs([first, second]).is_err());
    assert!(MakerAddress::from_multiaddrs(Vec::new()).is_err());
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn the_engine_accepts_the_deployed_challenge_window() {
    assert!(MAX_CAPTCHA_TIMEOUT_SECS >= 120);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_challenge_longer_than_the_dial_is_refused_before_it_is_shown() {
    let emitter = RecordingEmitter::answering("single-use-token");
    let mut connection = ScriptedConnection::challenged(MAX_CAPTCHA_TIMEOUT_SECS + 1);
    let remote_address = guarded_address("too-long.example");

    let error = complete_captcha_handshake(
        &mut connection,
        &emitter,
        &remote_address,
        scripted_lease_socket,
    )
    .await
    .expect_err("a challenge we cannot hold open should be refused");

    assert!(
        format!("{error:#}").contains("keeps a dial open for"),
        "unexpected error: {error:#}"
    );
    assert!(
        emitter.events.borrow().is_empty(),
        "a challenge we cannot honour should never reach the page"
    );
    assert!(
        connection.written.is_empty(),
        "a challenge we cannot honour should not be answered"
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn response_wire_shape_matches_the_guard_protocol() {
    let response = ClientControl::SubmitCaptcha {
        request_id: "request-id".to_owned(),
        token: "single-use-token".to_owned(),
    };

    assert_eq!(
        serde_json::to_value(response).unwrap(),
        serde_json::json!({
            "type": "submit_captcha",
            "request_id": "request-id",
            "token": "single-use-token"
        })
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn reconnect_lease_wire_shape_matches_the_guard_protocol() {
    let response = ClientControl::SubmitLease {
        request_id: "request-id".to_owned(),
        lease: "opaque-lease".to_owned(),
    };

    assert_eq!(
        serde_json::to_value(response).unwrap(),
        serde_json::json!({
            "type": "submit_lease",
            "request_id": "request-id",
            "lease": "opaque-lease"
        })
    );

    let accepted: ServerControl = serde_json::from_value(serde_json::json!({
        "type": "authorized",
        "connection": "accepted",
        "request_id": "request-id",
        "lease": "issued-lease"
    }))
    .expect("the lease acceptance should deserialize");
    assert!(matches!(
        accepted,
        ServerControl::Authorized {
            request_id,
            lease,
            connection: ConnectionOutcome::Accepted,
        } if request_id == "request-id" && lease == "issued-lease"
    ));
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_dial_after_a_restart_uses_the_stored_lease_without_a_captcha() {
    let remote_address = guarded_address("restarted.example");
    forget_captcha_lease(&remote_address);
    let cache_key = captcha_lease_cache_key(&captcha_lease_scope(&remote_address));
    crate::cache::put(&cache_key, "stored-lease")
        .await
        .expect("store the lease of the previous session");
    let emitter = RecordingEmitter::default();
    let mut connection = ScriptedConnection::challenged(120);
    connection.authorize("stored-lease", "accepted");

    complete_captcha_handshake(
        &mut connection,
        &emitter,
        &remote_address,
        scripted_lease_socket,
    )
    .await
    .expect("the stored lease should admit the dial");

    assert!(
        emitter.events.borrow().is_empty(),
        "a dial with a stored lease must not show a CAPTCHA"
    );
    let control = written_control(&connection);
    assert_eq!(control["type"], "submit_lease");
    assert_eq!(control["lease"], "stored-lease");
    crate::cache::remove(&cache_key)
        .await
        .expect("remove the stored lease");
    forget_captcha_lease(&remote_address);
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
        crate::test_storage::restore();
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn an_unreadable_lease_store_fails_only_the_dial() {
    let remote_address = guarded_address("unreadable.example");
    forget_captcha_lease(&remote_address);
    let emitter = RecordingEmitter::answering("unused-token");
    let mut connection = ScriptedConnection::challenged(120);

    let error = {
        let _storage = BrokenStorage::install();
        complete_captcha_handshake(
            &mut connection,
            &emitter,
            &remote_address,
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
async fn a_dial_without_a_lease_fails_at_once_and_shows_the_captcha() {
    let remote_address = guarded_address("shown.example");
    forget_captcha_lease(&remote_address);
    let emitter = RecordingEmitter::answering("captcha-token");
    let mut captcha_socket = ScriptedConnection::challenged(120);
    captcha_socket.authorize("solved-lease", "accepted");
    script_lease_socket(captcha_socket);
    let mut first = ScriptedConnection::challenged(120);

    let error = without_waiting(complete_captcha_handshake(
        &mut first,
        &emitter,
        &remote_address,
        scripted_lease_socket,
    ))
    .await
    .expect_err("a dial without a lease must fail");
    assert!(format!("{error:#}").contains("has no CAPTCHA reconnect lease"));
    assert_eq!(written_control(&first)["type"], "cancel");

    until("the CAPTCHA lease", || {
        matches!(
            captcha_lease_action(&remote_address),
            CaptchaLeaseAction::Resume(_)
        )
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

    let mut second = ScriptedConnection::challenged(120);
    second.authorize("solved-lease", "accepted");
    complete_captcha_handshake(
        &mut second,
        &emitter,
        &remote_address,
        scripted_lease_socket,
    )
    .await
    .expect("the next dial should send the solved lease");
    let control = written_control(&second);
    assert_eq!(control["type"], "submit_lease");
    assert_eq!(control["lease"], "solved-lease");
    assert_eq!(challenges(&emitter).len(), 1);
    forget_captcha_lease(&remote_address);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn an_open_captcha_is_reused_and_an_unsolved_one_never_blocks_a_dial() {
    let remote_address = guarded_address("unsolved.example");
    forget_captcha_lease(&remote_address);
    let emitter = RecordingEmitter::default();
    script_lease_socket(ScriptedConnection::challenged(120));

    redial_without_lease(&emitter, &remote_address).await;
    until("the CAPTCHA", || challenges(&emitter).len() == 1).await;
    redial_without_lease(&emitter, &remote_address).await;
    redial_without_lease(&emitter, &remote_address).await;
    assert_eq!(challenges(&emitter).len(), 1);
    assert_eq!(unused_lease_sockets(), 0);

    let request_id = challenges(&emitter).remove(0);
    crate::channel::resolve_captcha(&request_id, None).expect("close the CAPTCHA");
    until("the closed CAPTCHA", || {
        matches!(
            captcha_lease_action(&remote_address),
            CaptchaLeaseAction::Missing
        )
    })
    .await;
    script_lease_socket(ScriptedConnection::challenged(120));
    redial_without_lease(&emitter, &remote_address).await;
    until("the next CAPTCHA", || challenges(&emitter).len() == 2).await;
    let request_id = challenges(&emitter).remove(1);
    crate::channel::resolve_captcha(&request_id, None).expect("close the CAPTCHA");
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
    let first = guarded_address("first-guard.example");
    let second = guarded_address("second-guard.example");
    forget_captcha_lease(&first);
    forget_captcha_lease(&second);
    let emitter = RecordingEmitter::default();
    script_lease_socket(ScriptedConnection::challenged(120));

    redial_without_lease(&emitter, &first).await;
    until("the first CAPTCHA", || challenges(&emitter).len() == 1).await;
    script_lease_socket(ScriptedConnection::challenged(120));
    redial_without_lease(&emitter, &second).await;
    redial_without_lease(&emitter, &second).await;
    assert_eq!(challenges(&emitter).len(), 1);
    assert_eq!(unused_lease_sockets(), 1);

    let request_id = challenges(&emitter).remove(0);
    crate::channel::resolve_captcha(&request_id, None).expect("close the first CAPTCHA");
    until("the closed CAPTCHA", || {
        matches!(captcha_lease_action(&first), CaptchaLeaseAction::Missing)
    })
    .await;
    redial_without_lease(&emitter, &second).await;
    until("the second CAPTCHA", || challenges(&emitter).len() == 2).await;
    assert_eq!(unused_lease_sockets(), 0);

    let request_id = challenges(&emitter).remove(1);
    crate::channel::resolve_captcha(&request_id, None).expect("close the second CAPTCHA");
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
    let mut connection = ScriptedConnection::challenged(120);

    complete_captcha_handshake(
        &mut connection,
        &emitter,
        &remote_address,
        scripted_lease_socket,
    )
    .await
    .expect_err("the swarm dial must fail while another socket solves");

    assert!(emitter.events.borrow().is_empty());
    assert_eq!(written_control(&connection)["type"], "cancel");
    drop(solve);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn ensure_lease_returns_without_a_socket_when_a_lease_is_available() {
    let remote_address = guarded_address("available.example");
    let maker = MakerAddress::new(remote_address.clone()).expect("maker address");
    forget_captcha_lease(&remote_address);
    remember_captcha_lease(&remote_address, "available-lease".to_owned()).expect("remember lease");

    ensure_lease(&maker, true, &RecordingEmitter::default())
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
    let mut connection = ScriptedConnection::challenged(120);
    connection.authorize("shared-lease", "accepted");

    complete_captcha_solve(&mut connection, &emitter, solve, false)
        .await
        .expect("the solve should authorize");
    assert_eq!(
        waiter.await.expect("the waiter should finish"),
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
    assert_eq!(written_control(&connection)["type"], "submit_captcha");
    assert!(matches!(
        captcha_lease_action(&remote_address),
        CaptchaLeaseAction::Resume(lease) if lease == "shared-lease"
    ));
    forget_captcha_lease(&remote_address);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_refused_lease_notifies_its_scope() {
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
async fn a_verified_solve_keeps_its_lease_when_the_backend_is_unavailable() {
    let remote_address = guarded_address("unavailable.example");
    let maker = MakerAddress::new(remote_address.clone()).expect("maker address");
    forget_captcha_lease(&remote_address);
    let EnsureLeaseAction::Solve(solve) = captcha_ensure_action(&maker.multiaddrs) else {
        panic!("the first caller should own the solve")
    };

    finish_captcha_answer(
        solve,
        CaptchaOutcome::Authorized {
            connection: ConnectionOutcome::BackendUnavailable,
            lease: "verified-lease".to_owned(),
        },
    )
    .await
    .expect_err("the unavailable backend should still fail");

    assert!(matches!(
        captcha_lease_action(&remote_address),
        CaptchaLeaseAction::Resume(lease) if lease == "verified-lease"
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
        .finish(Some("persisted-lease".to_owned()))
        .await
        .expect("persist lease");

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
async fn a_silent_guard_times_out() {
    let mut connection = ScriptedConnection {
        incoming: VecDeque::new(),
        written: Vec::new(),
    };

    let Err(error) = receive_captcha_result(&mut connection, 0).await else {
        panic!("a silent guard should time out")
    };

    assert!(
        format!("{error:#}").contains("did not finish CAPTCHA verification in time"),
        "unexpected error: {error:#}"
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn submitting_a_token_does_not_restart_the_challenge_deadline() {
    let emitter = RecordingEmitter::default();
    let mut connection = ScriptedConnection::challenged(1);
    let remote_address = guarded_address("late-answer.example");
    let maker = MakerAddress::new(remote_address.clone()).expect("maker address");
    forget_captcha_lease(&remote_address);
    let EnsureLeaseAction::Solve(solve) = captcha_ensure_action(&maker.multiaddrs) else {
        panic!("the first caller should own the solve")
    };
    let mut handshake = Box::pin(complete_captcha_solve(
        &mut connection,
        &emitter,
        solve,
        true,
    ));
    assert!(futures::poll!(handshake.as_mut()).is_pending());
    let request_id = match emitter.events.borrow().as_slice() {
        [RecordedCaptchaEvent::Challenge { request_id, .. }] => request_id.clone(),
        _ => panic!("the guard should have opened one challenge"),
    };
    swap_p2p::timer::sleep(Duration::from_millis(600)).await;
    crate::channel::resolve_captcha(&request_id, Some("late-token".to_owned()))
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
async fn cancelling_a_solve_is_not_a_verification_failure() {
    let remote_address = guarded_address("cancelled.example");
    let maker = MakerAddress::new(remote_address).expect("maker address");
    let EnsureLeaseAction::Solve(solve) = captcha_ensure_action(&maker.multiaddrs) else {
        panic!("the first caller should own the solve")
    };
    let emitter = RecordingEmitter::default();
    let mut connection = ScriptedConnection::challenged(120);
    let mut handshake = Box::pin(complete_captcha_solve(
        &mut connection,
        &emitter,
        solve,
        true,
    ));
    assert!(futures::poll!(handshake.as_mut()).is_pending());
    let request_id = match emitter.events.borrow().as_slice() {
        [RecordedCaptchaEvent::Challenge { request_id, .. }] => request_id.clone(),
        _ => panic!("one challenge should be open"),
    };
    crate::channel::resolve_captcha(&request_id, None).expect("cancel challenge");
    handshake
        .await
        .expect_err("a cancelled connection must not proceed");
    assert_eq!(written_control(&connection)["type"], "cancel");
    assert!(matches!(
        emitter.events.borrow().last(),
        Some(RecordedCaptchaEvent::Finished {
            resolution: CaptchaResolution::Cancelled,
            ..
        })
    ));
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn dropped_solve_finishes_the_page_challenge() {
    let remote_address = guarded_address("dropped.example");
    let maker = MakerAddress::new(remote_address.clone()).expect("maker address");
    forget_captcha_lease(&remote_address);
    let EnsureLeaseAction::Solve(solve) = captcha_ensure_action(&maker.multiaddrs) else {
        panic!("the first caller should own the solve")
    };
    let emitter = RecordingEmitter::default();
    let mut connection = ScriptedConnection::challenged(120);
    let mut handshake = Box::pin(complete_captcha_solve(
        &mut connection,
        &emitter,
        solve,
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
        ClientControl::SubmitLease {
            request_id: "request-id".to_owned(),
            lease: "issued-lease".to_owned(),
        },
        ClientControl::Cancel {
            request_id: "request-id".to_owned(),
        },
    ];
    for (message, expected) in messages
        .into_iter()
        .zip(fixtures["client"].as_array().unwrap())
    {
        assert_eq!(serde_json::to_value(message).unwrap(), *expected);
    }
    for value in fixtures["server"].as_array().unwrap() {
        serde_json::from_value::<ServerControl>(value.clone()).unwrap();
    }
    for value in fixtures["invalid_server"].as_array().unwrap() {
        assert!(serde_json::from_value::<ServerControl>(value.clone()).is_err());
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn authorization_retains_the_lease_for_both_backend_outcomes() {
    for resume in [false, true] {
        for outcome in ["accepted", "backend_unavailable"] {
            let remote_address = guarded_address(&format!("{resume}-{outcome}.example"));
            let maker = MakerAddress::new(remote_address.clone()).expect("maker address");
            forget_captcha_lease(&remote_address);
            if resume {
                remember_captcha_lease(&remote_address, "existing-lease".to_owned())
                    .expect("remember lease");
            }
            let lease = if resume {
                "existing-lease"
            } else {
                "new-lease"
            };
            let mut connection = ScriptedConnection::challenged(120);
            connection.authorize(lease, outcome);
            let emitter = RecordingEmitter::answering("captcha-token");
            let result = if resume {
                complete_captcha_handshake(
                    &mut connection,
                    &emitter,
                    &remote_address,
                    scripted_lease_socket,
                )
                .await
            } else {
                let EnsureLeaseAction::Solve(solve) = captcha_ensure_action(&maker.multiaddrs)
                else {
                    panic!("the first caller should own the solve")
                };
                complete_captcha_solve(&mut connection, &emitter, solve, true).await
            };

            assert_eq!(result.is_ok(), outcome == "accepted");
            assert!(
                matches!(captcha_lease_action(&remote_address), CaptchaLeaseAction::Resume(saved) if saved == lease)
            );
            assert_eq!(
                written_control(&connection)["type"],
                if resume {
                    "submit_lease"
                } else {
                    "submit_captcha"
                }
            );
            forget_captcha_lease(&remote_address);
        }
    }
}

thread_local! {
    static LEASE_SOCKETS: RefCell<VecDeque<ScriptedConnection>> = RefCell::new(VecDeque::new());
}

fn scripted_lease_socket(_: Multiaddr) -> LocalBoxFuture<'static, Result<LeaseSocket>> {
    async {
        let socket = LEASE_SOCKETS
            .with(|sockets| sockets.borrow_mut().pop_front())
            .context("The test scripted no CAPTCHA socket")?;
        Ok(Box::new(socket) as LeaseSocket)
    }
    .boxed_local()
}

fn script_lease_socket(socket: ScriptedConnection) {
    LEASE_SOCKETS.with(|sockets| sockets.borrow_mut().push_back(socket));
}

fn unused_lease_sockets() -> usize {
    LEASE_SOCKETS.with(|sockets| sockets.borrow().len())
}

async fn without_waiting<T>(dial: impl std::future::Future<Output = T>) -> T {
    swap_p2p::timer::timeout(Duration::from_secs(1), dial)
        .await
        .expect("a dial must not wait for the person")
}

async fn redial_without_lease(emitter: &RecordingEmitter, remote_address: &Multiaddr) {
    let mut connection = ScriptedConnection::challenged(120);
    without_waiting(complete_captcha_handshake(
        &mut connection,
        emitter,
        remote_address,
        scripted_lease_socket,
    ))
    .await
    .expect_err("a dial without a lease must fail");
    assert_eq!(written_control(&connection)["type"], "cancel");
}

async fn until(what: &str, done: impl Fn() -> bool) {
    for _ in 0..100 {
        if done() {
            return;
        }
        swap_p2p::timer::sleep(Duration::from_millis(5)).await;
    }
    panic!("{what} did not happen");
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

fn written_control(connection: &ScriptedConnection) -> serde_json::Value {
    let length = u32::from_be_bytes(
        connection.written[..4]
            .try_into()
            .expect("the response should start with its length"),
    ) as usize;
    serde_json::from_slice(&connection.written[4..4 + length])
        .expect("the response should contain JSON")
}

const MAKER_PEER: &str = "12D3KooWGxRNSCR5bfpoBARLJJRqpqzYeFZdrP8mmrsEZwEQy4nV";

fn guarded_address(host: &str) -> Multiaddr {
    format!("/dns4/{host}/tcp/443/x-parity-wss/%2Fcaptcha-protected/p2p/{MAKER_PEER}")
        .parse()
        .expect("the test guard address should parse")
}
