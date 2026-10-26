use crate::channel::Emitter;
use anyhow::{bail, ensure, Context, Result};
use core::time::Duration;
use futures::{channel::oneshot, AsyncReadExt, AsyncWriteExt};
use libp2p::core::multiaddr::Protocol;
use libp2p::core::Transport as _;
use libp2p::{identity, relay, Multiaddr, PeerId};
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::collections::HashMap;
use uuid::Uuid;

const CAPTCHA_PATH: &str = "/captcha-protected";
const CAPTCHA_LEASE_CACHE_PREFIX: &str = "captcha-lease:";
const MAX_CONTROL_MESSAGE_BYTES: usize = 16 * 1024;

pub(crate) const MAX_CAPTCHA_TIMEOUT_SECS: u64 = 300;

const ENSURE_LEASE_CONNECT_DEADLINE: Duration = Duration::from_secs(30);

const CAPTCHA_UPGRADE_TIMEOUT: Duration = Duration::from_secs(MAX_CAPTCHA_TIMEOUT_SECS + 30);

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum ServerControl {
    ChallengePrompt {
        request_id: String,
        site_key: String,
        timeout_secs: u64,
    },
    Authorized {
        request_id: String,
        lease: String,
        connection: ConnectionOutcome,
    },
    Rejected {
        request_id: String,
        reason: RejectionReason,
    },
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ClientControl {
    SubmitLease { request_id: String, lease: String },
    SubmitCaptcha { request_id: String, token: String },
    Cancel { request_id: String },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
enum RejectionReason {
    Cancelled,
    InvalidResponse,
    InvalidLease,
    VerificationUnavailable,
}

impl std::fmt::Display for RejectionReason {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::Cancelled => "The CAPTCHA was cancelled",
            Self::InvalidResponse => "hCaptcha rejected the response",
            Self::InvalidLease => "The CAPTCHA reconnect lease is invalid or expired",
            Self::VerificationUnavailable => "hCaptcha verification is unavailable",
        })
    }
}

impl RejectionReason {
    fn into_error(self) -> anyhow::Error {
        match self {
            Self::Cancelled => CaptchaCancelled.into(),
            reason => anyhow::anyhow!(reason),
        }
    }
}

#[derive(Debug)]
pub(crate) struct CaptchaCancelled;

impl std::fmt::Display for CaptchaCancelled {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("The CAPTCHA was cancelled")
    }
}

impl std::error::Error for CaptchaCancelled {}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
enum ConnectionOutcome {
    Accepted,
    BackendUnavailable,
}

impl ConnectionOutcome {
    fn into_result(self) -> Result<()> {
        match self {
            Self::Accepted => Ok(()),
            Self::BackendUnavailable => {
                bail!("The maker is unavailable after CAPTCHA authorization")
            }
        }
    }
}

enum CaptchaLeaseState {
    Available(String),
    Solving(Vec<oneshot::Sender<Option<String>>>),
    Discarded,
}

enum CaptchaLeaseAction {
    Resume(String),
    Cancel { solving: bool },
}

enum EnsureLeaseAction {
    Ready,
    Wait(oneshot::Receiver<Option<String>>),
    Solve(CaptchaSolve),
}

enum CaptchaOutcome {
    Cancelled,
    Authorized {
        lease: String,
        connection: ConnectionOutcome,
    },
    Rejected {
        reason: RejectionReason,
    },
}

thread_local! {
    static CAPTCHA_LEASES: RefCell<HashMap<Multiaddr, CaptchaLeaseState>> = RefCell::new(HashMap::new());
    static CAPTCHA_PEERS: RefCell<HashMap<Multiaddr, PeerId>> = RefCell::new(HashMap::new());
    static CAPTCHA_REFUSALS: RefCell<HashMap<Multiaddr, tokio::sync::watch::Sender<u64>>> = RefCell::new(HashMap::new());
}

pub(crate) fn record_captcha_peers(maker: &MakerAddress) {
    CAPTCHA_PEERS.with(|peers| {
        let mut peers = peers.borrow_mut();
        for lease_scope in guarded_lease_scopes(&maker.multiaddrs) {
            peers.insert(lease_scope, maker.peer_id);
        }
    });
}

pub(crate) fn guarded_lease_scopes(addresses: &[Multiaddr]) -> Vec<Multiaddr> {
    let mut lease_scopes = Vec::new();
    for address in addresses
        .iter()
        .filter(|address| is_captcha_guarded(address))
    {
        let lease_scope = captcha_lease_scope(address);
        if !lease_scopes.contains(&lease_scope) {
            lease_scopes.push(lease_scope);
        }
    }
    lease_scopes
}

pub(crate) fn captcha_refusal_receivers(
    addresses: &[Multiaddr],
) -> Vec<tokio::sync::watch::Receiver<u64>> {
    CAPTCHA_REFUSALS.with(|refusals| {
        let mut refusals = refusals.borrow_mut();
        guarded_lease_scopes(addresses)
            .into_iter()
            .map(|lease_scope| {
                refusals
                    .entry(lease_scope)
                    .or_insert_with(|| tokio::sync::watch::channel(0).0)
                    .subscribe()
            })
            .collect()
    })
}

#[derive(Debug, Clone)]
pub struct MakerAddress {
    pub peer_id: PeerId,
    pub multiaddrs: Vec<Multiaddr>,
}

impl MakerAddress {
    pub fn new(multiaddr: Multiaddr) -> Result<Self> {
        Self::from_multiaddrs([multiaddr])
    }

    pub fn from_multiaddrs(multiaddrs: impl IntoIterator<Item = Multiaddr>) -> Result<Self> {
        let mut peer_id = None;
        let mut addresses = Vec::new();

        for multiaddr in multiaddrs {
            let Some(Protocol::P2p(address_peer_id)) = multiaddr.iter().last() else {
                bail!(
                    "The address must end in /p2p/<peer-id> so we can verify who we are talking to"
                );
            };

            if !is_websocket(&multiaddr) {
                bail!(
                    "A browser can only dial /ws and /wss addresses, and {multiaddr} is neither. \
                     The maker needs a WebSocket listener."
                );
            }

            if let Some(peer_id) = peer_id {
                ensure!(
                    peer_id == address_peer_id,
                    "Every maker address must end in the same peer id"
                );
            } else {
                peer_id = Some(address_peer_id);
            }

            if !addresses.contains(&multiaddr) {
                addresses.push(multiaddr);
            }
        }

        let peer_id = peer_id.context("At least one maker address is required")?;
        Ok(Self {
            peer_id,
            multiaddrs: addresses,
        })
    }

    pub fn primary(&self) -> &Multiaddr {
        &self.multiaddrs[0]
    }
}

pub fn is_websocket(address: &Multiaddr) -> bool {
    address
        .iter()
        .any(|p| matches!(p, Protocol::Ws(_) | Protocol::Wss(_)))
}

pub fn build<E>(
    identity: &identity::Keypair,
    emitter: E,
) -> Result<(
    libp2p::core::transport::Boxed<(PeerId, libp2p::core::muxing::StreamMuxerBox)>,
    relay::client::Behaviour,
)>
where
    E: Emitter + Clone + Send + Sync + 'static,
{
    let websocket_transport =
        libp2p::websocket_websys::Transport::default().and_then(move |mut connection, endpoint| {
            let emitter = emitter.clone();
            let remote_address = endpoint.get_remote_address().clone();
            let guarded = is_captcha_guarded(&remote_address);
            async move {
                if !guarded {
                    return Ok::<_, std::io::Error>(connection);
                }
                complete_captcha_handshake(&mut connection, &emitter, &remote_address)
                    .await
                    .map_err(|error| std::io::Error::other(format!("{error:#}")))?;
                Ok(connection)
            }
        });

    let (relay_transport, relay_behaviour) = relay::client::new(identity.public().to_peer_id());
    let transport = relay_transport.or_transport(websocket_transport).boxed();
    let transport = swap_p2p::transport::authenticate_and_multiplex_with_timeout(
        transport,
        identity,
        CAPTCHA_UPGRADE_TIMEOUT,
    )
    .context("Could not build the browser transport")?;

    Ok((transport, relay_behaviour))
}

fn is_captcha_guarded(address: &Multiaddr) -> bool {
    address.iter().any(|protocol| {
        matches!(
            protocol,
            Protocol::Ws(path) | Protocol::Wss(path) if path.as_ref() == CAPTCHA_PATH
        )
    })
}

async fn complete_captcha_handshake<C, E>(
    connection: &mut C,
    emitter: &E,
    remote_address: &Multiaddr,
) -> Result<()>
where
    C: futures::AsyncRead + futures::AsyncWrite + Unpin,
    E: Emitter,
{
    let ServerControl::ChallengePrompt {
        request_id,
        site_key: _,
        timeout_secs,
    } = receive_control(connection).await?
    else {
        bail!("The CAPTCHA guard did not start with a challenge");
    };
    Uuid::parse_str(&request_id).context("The CAPTCHA guard sent an invalid request id")?;
    ensure!(
        timeout_secs <= MAX_CAPTCHA_TIMEOUT_SECS,
        "The CAPTCHA guard asked for a {timeout_secs}s challenge, longer than the \
         {MAX_CAPTCHA_TIMEOUT_SECS}s this transport keeps a dial open for"
    );
    match captcha_lease_action(remote_address) {
        CaptchaLeaseAction::Resume(lease) => {
            resume_with_captcha_lease(connection, remote_address, request_id, lease, timeout_secs)
                .await
        }
        CaptchaLeaseAction::Cancel { solving } => {
            send_control(connection, &ClientControl::Cancel { request_id }).await?;
            if !solving {
                let lease_scope = captcha_lease_scope(remote_address);
                let peer_id = CAPTCHA_PEERS
                    .with(|peers| peers.borrow().get(&lease_scope).copied())
                    .context("No maker peer is recorded for the CAPTCHA lease scope")?;
                emitter.emit(crate::channel::EngineEvent::CaptchaAvailable {
                    peer_id: peer_id.to_string(),
                });
            }
            bail!("The swarm dial has no CAPTCHA reconnect lease")
        }
    }
}

pub(crate) async fn ensure_lease<E>(maker: &MakerAddress, required: bool, emitter: &E) -> Result<()>
where
    E: Emitter,
{
    let Some(remote_address) = maker
        .multiaddrs
        .iter()
        .find(|address| is_captcha_guarded(address))
    else {
        return Ok(());
    };

    let solve = loop {
        match captcha_ensure_action(&maker.multiaddrs) {
            EnsureLeaseAction::Ready => return Ok(()),
            EnsureLeaseAction::Wait(waiter) => {
                let lease = waiter
                    .await
                    .context("The in-flight CAPTCHA attempt was dropped")?;
                if lease.is_some() {
                    return Ok(());
                }
            }
            EnsureLeaseAction::Solve(solve) => break solve,
        }
    };

    let mut transport = libp2p::websocket_websys::Transport::default();
    let dial = transport
        .dial(
            remote_address.clone(),
            libp2p::core::transport::DialOpts {
                role: libp2p::core::Endpoint::Dialer,
                port_use: Default::default(),
            },
        )
        .map_err(|error| anyhow::anyhow!("Could not open the `ensure_lease` socket: {error}"))?;
    let mut connection = crate::deadline::within(
        "connecting the `ensure_lease` socket",
        ENSURE_LEASE_CONNECT_DEADLINE,
        dial,
    )
    .await
    .map_err(|elapsed| anyhow::anyhow!("{elapsed}"))?
    .context("Could not connect the `ensure_lease` socket")?;
    complete_captcha_solve(&mut connection, emitter, solve, required).await
}

async fn complete_captcha_solve<C, E>(
    connection: &mut C,
    emitter: &E,
    solve: CaptchaSolve,
    required: bool,
) -> Result<()>
where
    C: futures::AsyncRead + futures::AsyncWrite + Unpin,
    E: Emitter,
{
    let prompt = crate::deadline::within(
        "the CAPTCHA guard's challenge prompt",
        ENSURE_LEASE_CONNECT_DEADLINE,
        receive_control(connection),
    )
    .await
    .map_err(|elapsed| anyhow::anyhow!("{elapsed}"))??;
    let ServerControl::ChallengePrompt {
        request_id,
        site_key,
        timeout_secs,
    } = prompt
    else {
        bail!("The CAPTCHA guard did not start with a challenge");
    };
    Uuid::parse_str(&request_id).context("The CAPTCHA guard sent an invalid request id")?;
    ensure!(
        timeout_secs <= MAX_CAPTCHA_TIMEOUT_SECS,
        "The CAPTCHA guard asked for a {timeout_secs}s challenge, longer than the supported \
         {MAX_CAPTCHA_TIMEOUT_SECS}s window"
    );
    solve_captcha(
        connection,
        emitter,
        solve,
        request_id,
        site_key,
        timeout_secs,
        required,
    )
    .await
}

async fn solve_captcha<C, E>(
    connection: &mut C,
    emitter: &E,
    solve: CaptchaSolve,
    request_id: String,
    site_key: String,
    timeout_secs: u64,
    required: bool,
) -> Result<()>
where
    C: futures::AsyncRead + futures::AsyncWrite + Unpin,
    E: Emitter,
{
    let page_request_id = Uuid::new_v4().to_string();
    let completion = CaptchaCompletion::new(emitter, &page_request_id);
    let mut cancelled = false;
    let result = swap_p2p::timer::timeout(Duration::from_secs(timeout_secs), async {
        let answer = answer_captcha(
            connection,
            emitter,
            &page_request_id,
            request_id,
            site_key,
            timeout_secs,
            required,
        )
        .await?;
        cancelled = matches!(answer, CaptchaOutcome::Cancelled);
        finish_captcha_answer(solve, answer).await
    })
    .await
    .context("The maker did not finish CAPTCHA verification in time")
    .and_then(|result| result);
    let resolution = if cancelled {
        crate::channel::CaptchaResolution::Cancelled
    } else if let Err(error) = &result {
        crate::channel::CaptchaResolution::Failed(format!("{error:#}"))
    } else {
        crate::channel::CaptchaResolution::Verified
    };
    completion.finish(resolution);
    result
}

async fn finish_captcha_answer(solve: CaptchaSolve, answer: CaptchaOutcome) -> Result<()> {
    match answer {
        CaptchaOutcome::Cancelled => {
            solve.finish(None).await?;
            Err(CaptchaCancelled.into())
        }
        CaptchaOutcome::Authorized { lease, connection } => {
            solve.finish(Some(lease)).await?;
            connection.into_result()
        }
        CaptchaOutcome::Rejected { reason } => {
            solve.finish(None).await?;
            Err(reason.into_error())
        }
    }
}

fn captcha_lease_action(remote_address: &Multiaddr) -> CaptchaLeaseAction {
    let lease_scope = captcha_lease_scope(remote_address);
    CAPTCHA_LEASES.with(|leases| match leases.borrow().get(&lease_scope) {
        Some(CaptchaLeaseState::Available(lease)) => CaptchaLeaseAction::Resume(lease.clone()),
        Some(CaptchaLeaseState::Solving(_)) => CaptchaLeaseAction::Cancel { solving: true },
        Some(CaptchaLeaseState::Discarded) | None => CaptchaLeaseAction::Cancel { solving: false },
    })
}

fn captcha_ensure_action(remote_addresses: &[Multiaddr]) -> EnsureLeaseAction {
    let lease_scopes = guarded_lease_scopes(remote_addresses);
    CAPTCHA_LEASES.with(|leases| {
        let mut leases = leases.borrow_mut();
        if lease_scopes.iter().any(|lease_scope| {
            matches!(
                leases.get(lease_scope),
                Some(CaptchaLeaseState::Available(_))
            )
        }) {
            return EnsureLeaseAction::Ready;
        }

        let Some(lease_scope) = lease_scopes.first() else {
            return EnsureLeaseAction::Ready;
        };
        if let Some(CaptchaLeaseState::Solving(waiters)) = leases.get_mut(lease_scope) {
            let (sender, receiver) = oneshot::channel();
            waiters.push(sender);
            return EnsureLeaseAction::Wait(receiver);
        }

        leases.insert(lease_scope.clone(), CaptchaLeaseState::Solving(Vec::new()));
        EnsureLeaseAction::Solve(CaptchaSolve::new(lease_scope.clone()))
    })
}

pub(crate) async fn hydrate_captcha_leases(remote_addresses: &[Multiaddr]) -> Result<()> {
    let mut scopes = Vec::new();
    for remote_address in remote_addresses {
        if !is_captcha_guarded(remote_address) {
            continue;
        }
        let lease_scope = captcha_lease_scope(remote_address);
        if !scopes.contains(&lease_scope) {
            scopes.push(lease_scope);
        }
    }

    for lease_scope in scopes {
        let already_loaded =
            CAPTCHA_LEASES.with(|leases| leases.borrow().contains_key(&lease_scope));
        if already_loaded {
            continue;
        }
        let Some(lease) = load_captcha_lease(&lease_scope).await? else {
            continue;
        };
        validate_captcha_lease(&lease)?;
        CAPTCHA_LEASES.with(|leases| {
            let mut leases = leases.borrow_mut();
            if !leases.contains_key(&lease_scope) {
                leases.insert(lease_scope, CaptchaLeaseState::Available(lease));
            }
        });
    }

    Ok(())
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

async fn persist_captcha_lease(remote_address: &Multiaddr, lease: String) -> Result<()> {
    validate_captcha_lease(&lease)?;
    let lease_scope = captcha_lease_scope(remote_address);
    let persistence = spawn_captcha_lease_put(lease_scope.clone(), lease.clone());
    remember_captcha_lease(&lease_scope, lease)?;
    await_captcha_lease_cache(persistence, "store", &lease_scope).await;
    Ok(())
}

fn forget_captcha_lease(remote_address: &Multiaddr) {
    let lease_scope = captcha_lease_scope(remote_address);
    CAPTCHA_LEASES.with(|leases| {
        leases.borrow_mut().remove(&lease_scope);
    });
}

async fn discard_captcha_lease(remote_address: &Multiaddr) -> Result<()> {
    let lease_scope = captcha_lease_scope(remote_address);
    CAPTCHA_LEASES.with(|leases| {
        leases
            .borrow_mut()
            .insert(lease_scope.clone(), CaptchaLeaseState::Discarded);
    });
    CAPTCHA_REFUSALS.with(|refusals| {
        let mut refusals = refusals.borrow_mut();
        refusals
            .entry(lease_scope.clone())
            .or_insert_with(|| tokio::sync::watch::channel(0).0)
            .send_modify(|refusals| *refusals += 1);
    });
    let persistence = spawn_captcha_lease_remove(lease_scope.clone());
    await_captcha_lease_cache(persistence, "remove", &lease_scope).await;
    Ok(())
}

fn finish_captcha_solve(remote_address: &Multiaddr, lease: Option<String>) {
    let lease_scope = captcha_lease_scope(remote_address);
    let waiters = CAPTCHA_LEASES.with(|leases| {
        let mut leases = leases.borrow_mut();
        let waiters = match leases.remove(&lease_scope) {
            Some(CaptchaLeaseState::Solving(waiters)) => waiters,
            _ => Vec::new(),
        };
        if let Some(lease) = lease.clone() {
            leases.insert(lease_scope, CaptchaLeaseState::Available(lease));
        }
        waiters
    });
    for waiter in waiters {
        let _ = waiter.send(lease.clone());
    }
}

fn captcha_lease_scope(remote_address: &Multiaddr) -> Multiaddr {
    let mut scope = Multiaddr::empty();
    for protocol in remote_address.iter() {
        match protocol {
            Protocol::Ws(_) => {
                scope.push(Protocol::Ws("/".into()));
                break;
            }
            Protocol::Wss(_) => {
                scope.push(Protocol::Wss("/".into()));
                break;
            }
            protocol => scope.push(protocol.acquire()),
        }
    }
    scope
}

fn validate_captcha_lease(lease: &str) -> Result<()> {
    ensure!(!lease.trim().is_empty(), "The CAPTCHA lease is empty");
    ensure!(lease.len() <= 8 * 1024, "The CAPTCHA lease is too large");
    Ok(())
}

fn captcha_lease_cache_key(lease_scope: &Multiaddr) -> String {
    format!("{CAPTCHA_LEASE_CACHE_PREFIX}{lease_scope}")
}

async fn load_captcha_lease(lease_scope: &Multiaddr) -> Result<Option<String>> {
    crate::cache::get(&captcha_lease_cache_key(lease_scope)).await
}

fn spawn_captcha_lease_put(lease_scope: Multiaddr, lease: String) -> oneshot::Receiver<Result<()>> {
    let (sender, receiver) = oneshot::channel();
    wasm_bindgen_futures::spawn_local(async move {
        let result = crate::cache::put(&captcha_lease_cache_key(&lease_scope), &lease).await;
        let _ = sender.send(result);
    });
    receiver
}

fn spawn_captcha_lease_remove(lease_scope: Multiaddr) -> oneshot::Receiver<Result<()>> {
    let (sender, receiver) = oneshot::channel();
    wasm_bindgen_futures::spawn_local(async move {
        let result = crate::cache::remove(&captcha_lease_cache_key(&lease_scope)).await;
        let _ = sender.send(result);
    });
    receiver
}

async fn await_captcha_lease_cache(
    operation: oneshot::Receiver<Result<()>>,
    action: &str,
    lease_scope: &Multiaddr,
) {
    match operation.await {
        Ok(Ok(())) => {}
        Ok(Err(error)) => tracing::warn!(
            target: "moksha_engine",
            %error,
            %lease_scope,
            "Could not {action} the CAPTCHA reconnect lease",
        ),
        Err(error) => tracing::warn!(
            target: "moksha_engine",
            %error,
            %lease_scope,
            "The task to {action} the CAPTCHA reconnect lease stopped",
        ),
    }
}

async fn resume_with_captcha_lease<C>(
    connection: &mut C,
    remote_address: &Multiaddr,
    request_id: String,
    lease: String,
    timeout_secs: u64,
) -> Result<()>
where
    C: futures::AsyncRead + futures::AsyncWrite + Unpin,
{
    let result = resume_captcha_handshake(connection, request_id, lease, timeout_secs).await?;
    finish_captcha_resume(remote_address, result).await
}

async fn finish_captcha_resume(remote_address: &Multiaddr, result: CaptchaOutcome) -> Result<()> {
    match result {
        CaptchaOutcome::Authorized { lease, connection } => {
            persist_captcha_lease(remote_address, lease).await?;
            connection.into_result()
        }
        CaptchaOutcome::Rejected {
            reason: RejectionReason::InvalidLease,
        } => {
            discard_captcha_lease(remote_address).await?;
            bail!(RejectionReason::InvalidLease)
        }
        CaptchaOutcome::Rejected { reason } => Err(reason.into_error()),
        CaptchaOutcome::Cancelled => Err(CaptchaCancelled.into()),
    }
}

async fn resume_captcha_handshake<C>(
    connection: &mut C,
    request_id: String,
    lease: String,
    timeout_secs: u64,
) -> Result<CaptchaOutcome>
where
    C: futures::AsyncRead + futures::AsyncWrite + Unpin,
{
    send_control(
        connection,
        &ClientControl::SubmitLease {
            request_id: request_id.clone(),
            lease,
        },
    )
    .await?;
    receive_captcha_outcome(connection, &request_id, timeout_secs).await
}

struct CaptchaSolve {
    remote_address: Multiaddr,
    finished: bool,
}

impl CaptchaSolve {
    fn new(remote_address: Multiaddr) -> Self {
        Self {
            remote_address,
            finished: false,
        }
    }

    async fn finish(mut self, lease: Option<String>) -> Result<()> {
        if let Some(lease) = lease.as_ref() {
            validate_captcha_lease(lease)?;
        }
        let persistence = if let Some(lease) = lease.as_ref() {
            Some(spawn_captcha_lease_put(
                self.remote_address.clone(),
                lease.clone(),
            ))
        } else {
            None
        };
        finish_captcha_solve(&self.remote_address, lease);
        self.finished = true;
        if let Some(persistence) = persistence {
            await_captcha_lease_cache(persistence, "store", &self.remote_address).await;
        }
        Ok(())
    }
}

impl Drop for CaptchaSolve {
    fn drop(&mut self) {
        if !self.finished {
            finish_captcha_solve(&self.remote_address, None);
        }
    }
}

struct CaptchaCompletion<'a, E: Emitter> {
    emitter: &'a E,
    request_id: &'a str,
}

impl<'a, E: Emitter> CaptchaCompletion<'a, E> {
    fn new(emitter: &'a E, request_id: &'a str) -> Self {
        Self {
            emitter,
            request_id,
        }
    }

    fn finish(self, resolution: crate::channel::CaptchaResolution) {
        crate::channel::finish_captcha(self.emitter, self.request_id, resolution);
    }
}

impl<E: Emitter> Drop for CaptchaCompletion<'_, E> {
    fn drop(&mut self) {
        crate::channel::finish_captcha(
            self.emitter,
            self.request_id,
            crate::channel::CaptchaResolution::Cancelled,
        );
    }
}

async fn answer_captcha<C, E>(
    connection: &mut C,
    emitter: &E,
    page_request_id: &str,
    guard_request_id: String,
    site_key: String,
    timeout_secs: u64,
    required: bool,
) -> Result<CaptchaOutcome>
where
    C: futures::AsyncRead + futures::AsyncWrite + Unpin,
    E: Emitter,
{
    let token = crate::channel::await_captcha_response(
        emitter,
        page_request_id,
        &site_key,
        timeout_secs,
        required,
    )
    .await?;
    let Some(token) = token else {
        send_control(
            connection,
            &ClientControl::Cancel {
                request_id: guard_request_id,
            },
        )
        .await?;
        return Ok(CaptchaOutcome::Cancelled);
    };
    send_control(
        connection,
        &ClientControl::SubmitCaptcha {
            request_id: guard_request_id.clone(),
            token,
        },
    )
    .await?;

    receive_captcha_outcome(connection, &guard_request_id, timeout_secs).await
}

async fn receive_captcha_outcome<C>(
    connection: &mut C,
    expected_request_id: &str,
    timeout_secs: u64,
) -> Result<CaptchaOutcome>
where
    C: futures::AsyncRead + Unpin,
{
    match receive_captcha_result(connection, timeout_secs).await? {
        ServerControl::Authorized {
            request_id,
            lease,
            connection,
        } => {
            ensure!(
                request_id == expected_request_id,
                "The CAPTCHA authorization request id did not match"
            );
            validate_captcha_lease(&lease)?;
            Ok(CaptchaOutcome::Authorized { lease, connection })
        }
        ServerControl::Rejected { request_id, reason } => {
            ensure!(
                request_id == expected_request_id,
                "The CAPTCHA rejection request id did not match"
            );
            Ok(CaptchaOutcome::Rejected { reason })
        }
        ServerControl::ChallengePrompt { .. } => bail!("The CAPTCHA guard sent a second challenge"),
    }
}

async fn receive_captcha_result<C>(connection: &mut C, timeout_secs: u64) -> Result<ServerControl>
where
    C: futures::AsyncRead + Unpin,
{
    swap_p2p::timer::timeout(
        Duration::from_secs(timeout_secs),
        receive_control(connection),
    )
    .await
    .context("The maker did not finish CAPTCHA verification in time")?
}

async fn send_control<C: futures::AsyncWrite + Unpin, T: Serialize>(
    connection: &mut C,
    message: &T,
) -> Result<()> {
    let json = serde_json::to_vec(message).context("Could not serialize the CAPTCHA response")?;
    ensure!(
        json.len() <= MAX_CONTROL_MESSAGE_BYTES,
        "The CAPTCHA response is too large"
    );
    let length = u32::try_from(json.len()).context("The CAPTCHA response is too large")?;
    connection
        .write_all(&length.to_be_bytes())
        .await
        .context("Could not write the CAPTCHA response length")?;
    connection
        .write_all(&json)
        .await
        .context("Could not write the CAPTCHA response")?;
    connection
        .flush()
        .await
        .context("Could not flush the CAPTCHA response")
}

async fn receive_control<C: futures::AsyncRead + Unpin, T: for<'de> Deserialize<'de>>(
    connection: &mut C,
) -> Result<T> {
    let mut length = [0u8; 4];
    connection
        .read_exact(&mut length)
        .await
        .context("Could not read the CAPTCHA control length")?;
    let length = u32::from_be_bytes(length) as usize;
    ensure!(
        length <= MAX_CONTROL_MESSAGE_BYTES,
        "The CAPTCHA control message is too large"
    );
    let mut json = vec![0u8; length];
    connection
        .read_exact(&mut json)
        .await
        .context("Could not read the CAPTCHA control message")?;
    serde_json::from_slice(&json).context("The CAPTCHA control message is invalid")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::channel::{CaptchaChallenge, CaptchaFinished, CaptchaResolution, EngineEvent};
    use futures::task::{Context as TaskContext, Poll};
    use std::borrow::Cow;
    use std::cell::RefCell;
    use std::collections::VecDeque;
    use std::io;
    use std::pin::Pin;
    use std::rc::Rc;

    #[derive(Debug, PartialEq, Eq)]
    enum RecordedCaptchaEvent {
        Challenge {
            request_id: String,
            required: bool,
        },
        Available(String),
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

            if let EngineEvent::CaptchaAvailable { peer_id } = event {
                self.events
                    .borrow_mut()
                    .push(RecordedCaptchaEvent::Available(peer_id));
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

        fn poll_flush(
            self: Pin<&mut Self>,
            _context: &mut TaskContext<'_>,
        ) -> Poll<io::Result<()>> {
            Poll::Ready(Ok(()))
        }

        fn poll_close(
            self: Pin<&mut Self>,
            _context: &mut TaskContext<'_>,
        ) -> Poll<io::Result<()>> {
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
        let first: Multiaddr = "/dns4/one.example/tcp/443/wss/p2p/12D3KooWGRvf7qVQDrNR5nfYD6rKrbgeTi9x8RrbdxbmsPvxL4mw"
            .parse()
            .unwrap();
        let second: Multiaddr = "/dns4/two.example/tcp/443/wss/p2p/12D3KooWMc39w7bZz4RLmJKuUiK9YkbKoEHACZWcL71XNns5dPuD"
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

        let error = complete_captcha_handshake(&mut connection, &emitter, &remote_address)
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
    async fn a_gate_without_a_lease_cancels_and_names_the_maker() {
        let remote_address = guarded_address("deferred.example");
        let maker = MakerAddress::new(remote_address.clone()).expect("maker address");
        record_captcha_peers(&maker);
        forget_captcha_lease(&remote_address);
        let emitter = RecordingEmitter::answering("unused-token");
        let mut connection = ScriptedConnection::challenged(120);

        let error = complete_captcha_handshake(&mut connection, &emitter, &remote_address)
            .await
            .expect_err("a swarm dial without a lease must fail");

        assert!(
            format!("{error:#}").contains("has no CAPTCHA reconnect lease"),
            "unexpected error: {error:#}"
        );
        assert_eq!(
            emitter.events.borrow().as_slice(),
            [RecordedCaptchaEvent::Available(MAKER_PEER.to_owned())]
        );
        assert_eq!(written_control(&connection)["type"], "cancel");
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    async fn a_gate_cancels_silently_while_ensure_lease_solves() {
        let remote_address = guarded_address("solving.example");
        let maker = MakerAddress::new(remote_address.clone()).expect("maker address");
        record_captcha_peers(&maker);
        forget_captcha_lease(&remote_address);
        let EnsureLeaseAction::Solve(solve) = captcha_ensure_action(&maker.multiaddrs) else {
            panic!("the first caller should own the solve")
        };
        let emitter = RecordingEmitter::answering("unused-token");
        let mut connection = ScriptedConnection::challenged(120);

        complete_captcha_handshake(&mut connection, &emitter, &remote_address)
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
        remember_captcha_lease(&remote_address, "available-lease".to_owned())
            .expect("remember lease");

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
        remember_captcha_lease(&remote_address, "expired-lease".to_owned())
            .expect("remember lease");
        let mut refusals =
            captcha_refusal_receivers(std::slice::from_ref(&remote_address)).remove(0);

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
            CaptchaLeaseAction::Cancel { solving: false }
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
    #[ignore = "requires browser storage fixture"]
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
            serde_json::from_str(include_str!("../tests/fixtures/captcha-control.json")).unwrap();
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
                    complete_captcha_handshake(&mut connection, &emitter, &remote_address).await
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
}
