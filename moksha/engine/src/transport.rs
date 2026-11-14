use crate::channel::Emitter;
use anyhow::{bail, ensure, Context, Result};
use core::time::Duration;
use futures::future::LocalBoxFuture;
use futures::{channel::oneshot, AsyncReadExt, AsyncWriteExt, FutureExt};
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
            reason => CaptchaError::Rejected(reason.to_string()).into(),
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub(crate) enum CaptchaError {
    #[error("{0}")]
    Rejected(String),
    #[error("The maker did not finish CAPTCHA verification in time")]
    VerificationTimedOut,
    #[error("The maker is unavailable after CAPTCHA authorization")]
    MakerUnavailable,
}

fn verification_timed_out() -> CaptchaError {
    CaptchaError::VerificationTimedOut
}

#[derive(Debug, thiserror::Error)]
#[error("The swarm dial has no CAPTCHA reconnect lease")]
pub(crate) struct NoCaptchaLease;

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
                bail!(CaptchaError::MakerUnavailable)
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
    Wait,
    Missing,
}

type LeaseSocket = Box<dyn LeaseSocketIo>;

trait LeaseSocketIo: futures::AsyncRead + futures::AsyncWrite + Unpin {}

impl<T: futures::AsyncRead + futures::AsyncWrite + Unpin> LeaseSocketIo for T {}

type OpenLeaseSocket = fn(Multiaddr) -> LocalBoxFuture<'static, Result<LeaseSocket>>;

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
    static CAPTCHA_REFUSALS: RefCell<HashMap<Multiaddr, tokio::sync::watch::Sender<u64>>> = RefCell::new(HashMap::new());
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
                complete_captcha_handshake(
                    &mut connection,
                    &emitter,
                    &remote_address,
                    open_lease_socket,
                )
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
    open_socket: OpenLeaseSocket,
) -> Result<()>
where
    C: futures::AsyncRead + futures::AsyncWrite + Unpin,
    E: Emitter + Clone + 'static,
{
    let result = captcha_handshake(connection, emitter, remote_address, open_socket).await;
    match &result {
        Ok(()) => tracing::info!(
            %remote_address,
            "The CAPTCHA guard admitted the dial",
        ),
        Err(error) if error.is::<NoCaptchaLease>() => tracing::info!(
            %remote_address,
            "The dial has no CAPTCHA lease, so it cancels the guard's challenge",
        ),
        Err(error) => tracing::warn!(
            %remote_address,
            error = format!("{error:#}"),
            "The CAPTCHA guard did not admit the dial",
        ),
    }
    result
}

async fn captcha_handshake<C, E>(
    connection: &mut C,
    emitter: &E,
    remote_address: &Multiaddr,
    open_socket: OpenLeaseSocket,
) -> Result<()>
where
    C: futures::AsyncRead + futures::AsyncWrite + Unpin,
    E: Emitter + Clone + 'static,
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
    hydrate_captcha_leases(std::slice::from_ref(remote_address))
        .await
        .context("Could not load the maker's CAPTCHA reconnect lease")?;
    match captcha_lease_action(remote_address) {
        CaptchaLeaseAction::Resume(lease) => {
            return resume_with_captcha_lease(
                connection,
                remote_address,
                request_id,
                lease,
                timeout_secs,
            )
            .await;
        }
        CaptchaLeaseAction::Wait => {}
        CaptchaLeaseAction::Missing => show_captcha(remote_address, emitter, open_socket),
    }
    send_control(connection, &ClientControl::Cancel { request_id }).await?;
    bail!(NoCaptchaLease)
}

fn show_captcha<E>(remote_address: &Multiaddr, emitter: &E, open_socket: OpenLeaseSocket)
where
    E: Emitter + Clone + 'static,
{
    let solving = CAPTCHA_LEASES.with(|leases| {
        leases
            .borrow()
            .values()
            .any(|state| matches!(state, CaptchaLeaseState::Solving(_)))
    });
    if solving {
        return;
    }
    let EnsureLeaseAction::Solve(solve) =
        captcha_ensure_action(std::slice::from_ref(remote_address))
    else {
        return;
    };
    let remote_address = remote_address.clone();
    let emitter = emitter.clone();
    wasm_bindgen_futures::spawn_local(async move {
        let _ = solve_on_lease_socket(remote_address, &emitter, solve, false, open_socket).await;
    });
}

async fn solve_on_lease_socket<E>(
    remote_address: Multiaddr,
    emitter: &E,
    solve: CaptchaSolve,
    required: bool,
    open_socket: OpenLeaseSocket,
) -> Result<()>
where
    E: Emitter,
{
    let result = async {
        let mut socket = open_socket(remote_address.clone()).await?;
        complete_captcha_solve(&mut socket, emitter, solve, required).await
    }
    .await;
    match &result {
        Ok(()) => tracing::info!(
            %remote_address,
            "The CAPTCHA guard verified the answer and gave a lease",
        ),
        Err(error) if error.is::<CaptchaCancelled>() => tracing::info!(
            %remote_address,
            "The CAPTCHA was cancelled",
        ),
        Err(error) => tracing::warn!(
            %remote_address,
            error = format!("{error:#}"),
            "The CAPTCHA step failed",
        ),
    }
    result
}

fn open_lease_socket(remote_address: Multiaddr) -> LocalBoxFuture<'static, Result<LeaseSocket>> {
    async move {
        let mut transport = libp2p::websocket_websys::Transport::default();
        let dial = transport
            .dial(
                remote_address,
                libp2p::core::transport::DialOpts {
                    role: libp2p::core::Endpoint::Dialer,
                    port_use: Default::default(),
                },
            )
            .map_err(|error| anyhow::anyhow!("Could not open the CAPTCHA socket: {error}"))?;
        let connection = crate::deadline::within(
            "connecting the CAPTCHA socket",
            ENSURE_LEASE_CONNECT_DEADLINE,
            dial,
        )
        .await
        .map_err(|elapsed| anyhow::anyhow!("{elapsed}"))?
        .context("Could not connect the CAPTCHA socket")?;
        Ok(Box::new(connection) as LeaseSocket)
    }
    .boxed_local()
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
    hydrate_captcha_leases(&maker.multiaddrs)
        .await
        .context("Could not load the maker's CAPTCHA reconnect lease")?;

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

    solve_on_lease_socket(
        remote_address.clone(),
        emitter,
        solve,
        required,
        open_lease_socket,
    )
    .await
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
    tracing::info!(
        lease_scope = %solve.remote_address,
        %request_id,
        timeout_secs,
        required,
        "The CAPTCHA guard sent a challenge, and the page asks the person",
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
    .context(verification_timed_out())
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
        Some(CaptchaLeaseState::Solving(_)) => CaptchaLeaseAction::Wait,
        Some(CaptchaLeaseState::Discarded) | None => CaptchaLeaseAction::Missing,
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

async fn hydrate_captcha_leases(remote_addresses: &[Multiaddr]) -> Result<()> {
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
        let Some(lease) = spawn_captcha_lease_get(lease_scope.clone())
            .await
            .context("The task to load the CAPTCHA reconnect lease stopped")??
        else {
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

fn spawn_captcha_lease_get(lease_scope: Multiaddr) -> oneshot::Receiver<Result<Option<String>>> {
    let (sender, receiver) = oneshot::channel();
    wasm_bindgen_futures::spawn_local(async move {
        let result = crate::cache::get(&captcha_lease_cache_key(&lease_scope)).await;
        let _ = sender.send(result);
    });
    receiver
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
            %error,
            %lease_scope,
            "Could not {action} the CAPTCHA reconnect lease",
        ),
        Err(error) => tracing::warn!(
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
    .context(verification_timed_out())?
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
mod tests;
