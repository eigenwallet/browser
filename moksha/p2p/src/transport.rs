mod funds;
use anyhow::{bail, ensure, Context, Result};
use bitcoin::hex::FromHex;
use core::time::Duration;
use data_encoding::BASE64URL_NOPAD;
pub use funds::{AdmissionKeys, FundsRequest};
use funds::{ProvenUtxo, UtxoProofOffer};
use futures::channel::oneshot;
use futures::future::{BoxFuture, LocalBoxFuture};
use futures::{
    AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, FutureExt, StreamExt, TryFutureExt,
};
use libp2p::core::multiaddr::Protocol;
use libp2p::core::muxing::StreamMuxerBox;
use libp2p::core::transport::{DialOpts, ListenerId, TransportError, TransportEvent};
use libp2p::core::{Endpoint, Transport as _};
use libp2p::{identity, relay, Multiaddr, PeerId};
use moksha_protocol::{CaptchaChallenge, CaptchaResolution, Emitter};
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::collections::HashMap;
use std::pin::Pin;
use std::task::{Context as TaskContext, Poll};
use std::{fmt, io};
use tokio::sync::watch;
use uuid::Uuid;

const CAPTCHA_PATH: &str = "/captcha-protected";
const CAPTCHA_LEASE_CACHE_PREFIX: &str = "captcha-lease:";
const MAX_CONTROL_MESSAGE_BYTES: usize = 16 * 1024;
const PEER_SIGNATURE_DOMAIN: &[u8] = b"eigenwallet/moksha-guard/peer-signature/v1";

pub(crate) const MAX_CAPTCHA_TIMEOUT_SECS: u64 = 300;

const ENSURE_LEASE_CONNECT_DEADLINE: Duration = Duration::from_secs(30);

const CAPTCHA_UPGRADE_TIMEOUT: Duration = Duration::from_secs(MAX_CAPTCHA_TIMEOUT_SECS + 30);

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum ServerControl {
    ChallengeOffer {
        request_id: String,
        timeout_secs: u64,
        captcha: CaptchaOffer,
        peer_signature: Option<PeerSignatureOffer>,
        utxo_proof: Option<UtxoProofOffer>,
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
    MethodDeclined {
        request_id: String,
        method: VerificationMethod,
        reason: DeclineReason,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CaptchaOffer {
    site_key: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PeerSignatureOffer {
    maker_peer_id: String,
    nonce: String,
    expires_at: u64,
}

#[derive(Serialize)]
struct PeerSignature {
    public_key: String,
    signature: String,
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ClientControl {
    SubmitUtxoProof {
        request_id: String,
        utxos: Vec<ProvenUtxo>,
        #[serde(skip_serializing_if = "Option::is_none")]
        peer_signature: Option<PeerSignature>,
    },
    SubmitCaptcha {
        request_id: String,
        token: String,
    },
    SubmitPeerSignature {
        request_id: String,
        #[serde(flatten)]
        proof: PeerSignature,
    },
    Cancel {
        request_id: String,
    },
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum VerificationMethod {
    Captcha,
    PeerSignature,
    UtxoProof,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
enum DeclineReason {
    InsufficientFunds,
    NotTrusted,
    InvalidProof,
    Unavailable,
}

impl fmt::Display for DeclineReason {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::InsufficientFunds => "insufficient funds",
            Self::NotTrusted => "this wallet is not on the maker's trusted peer list",
            Self::InvalidProof => "the proof was invalid or expired",
            Self::Unavailable => "verification is unavailable",
        })
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
enum RejectionReason {
    Cancelled,
    InvalidResponse,
    InvalidLease,
    VerificationUnavailable,
}

impl fmt::Display for RejectionReason {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::Cancelled => "The CAPTCHA was cancelled",
            Self::InvalidResponse => "The maker declined every verification method",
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
pub enum CaptchaError {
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

#[derive(Debug, Clone, Copy, thiserror::Error)]
#[error("The CAPTCHA was cancelled")]
pub struct CaptchaCancelled;

type LeaseResult = Result<Option<String>, CaptchaCancelled>;

struct PeerProof {
    keys: AdmissionKeys,
    maker: PeerId,
    address: Multiaddr,
}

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
    Solving(Vec<oneshot::Sender<LeaseResult>>),
    Discarded,
}

enum CaptchaLeaseAction {
    Resume(String),
    Wait,
    Missing,
}

type LeaseSocket = Box<dyn LeaseSocketIo>;

trait LeaseSocketIo: AsyncRead + AsyncWrite + Unpin {}

impl<T: AsyncRead + AsyncWrite + Unpin> LeaseSocketIo for T {}

type OpenLeaseSocket = fn(Multiaddr) -> LocalBoxFuture<'static, Result<LeaseSocket>>;

enum EnsureLeaseAction {
    Ready,
    Wait(oneshot::Receiver<LeaseResult>),
    Solve(CaptchaSolve),
}

struct ChallengePrompt {
    request_id: String,
    site_key: String,
    timeout_secs: u64,
    funds: Option<(UtxoProofOffer, PeerProof)>,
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
    static CAPTCHA_REFUSALS: RefCell<HashMap<Multiaddr, watch::Sender<u64>>> = RefCell::new(HashMap::new());
}

pub fn guarded_lease_scopes(addresses: &[Multiaddr]) -> Vec<Multiaddr> {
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

pub fn captcha_refusal_receivers(
    addresses: &[Multiaddr],
) -> Vec<watch::Receiver<u64>> {
    CAPTCHA_REFUSALS.with(|refusals| {
        let mut refusals = refusals.borrow_mut();
        guarded_lease_scopes(addresses)
            .into_iter()
            .map(|lease_scope| {
                refusals
                    .entry(lease_scope)
                    .or_insert_with(|| watch::channel(0).0)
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
}

#[cfg(test)]
impl MakerAddress {
    fn new(multiaddr: Multiaddr) -> Result<Self> {
        Self::from_multiaddrs([multiaddr])
    }

    fn primary(&self) -> &Multiaddr {
        &self.multiaddrs[0]
    }
}

fn is_websocket(address: &Multiaddr) -> bool {
    address
        .iter()
        .any(|p| matches!(p, Protocol::Ws(_) | Protocol::Wss(_)))
}

pub fn build<E>(
    keys: &AdmissionKeys,
    emitter: E,
) -> Result<(
    libp2p::core::transport::Boxed<(PeerId, StreamMuxerBox)>,
    relay::client::Behaviour,
)>
where
    E: Emitter + Clone + Send + Sync + 'static,
{
    let identity = &keys.identity;
    let taker = keys.clone();
    let websocket_transport = LeaseDialTransport.and_then(move |mut connection, endpoint| {
        let emitter = emitter.clone();
        let taker = taker.clone();
        let remote_address = endpoint.get_remote_address().clone();
        let guarded = is_captcha_guarded(&remote_address);
        async move {
            if !guarded {
                return Ok::<_, io::Error>(connection);
            }
            complete_captcha_handshake(
                &mut connection,
                &emitter,
                &remote_address,
                &taker,
                open_lease_socket,
            )
            .await
            .map_err(|error| io::Error::other(format!("{error:#}")))?;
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

struct LeaseDialTransport;

impl libp2p::core::Transport for LeaseDialTransport {
    type Output = libp2p::websocket_websys::Connection;
    type Error = io::Error;
    type ListenerUpgrade = futures::future::Pending<Result<Self::Output, Self::Error>>;
    type Dial = BoxFuture<'static, Result<Self::Output, Self::Error>>;

    fn listen_on(
        &mut self,
        _: ListenerId,
        address: Multiaddr,
    ) -> Result<(), TransportError<Self::Error>> {
        Err(TransportError::MultiaddrNotSupported(address))
    }

    fn remove_listener(&mut self, _: ListenerId) -> bool {
        false
    }

    fn dial(
        &mut self,
        address: Multiaddr,
        opts: DialOpts,
    ) -> Result<Self::Dial, TransportError<Self::Error>> {
        if is_captcha_guarded(&address) {
            return Ok(dial_captcha_guard(address, opts)
                .map_err(|error| io::Error::other(format!("{error:#}")))
                .boxed());
        }
        let dial = libp2p::websocket_websys::Transport::default()
            .dial(address, opts)
            .map_err(|error| error.map(io::Error::other))?;
        Ok(dial.map_err(io::Error::other).boxed())
    }

    fn poll(
        self: Pin<&mut Self>,
        _: &mut TaskContext<'_>,
    ) -> Poll<TransportEvent<Self::ListenerUpgrade, Self::Error>> {
        Poll::Pending
    }
}

async fn dial_captcha_guard(
    remote_address: Multiaddr,
    opts: DialOpts,
) -> Result<libp2p::websocket_websys::Connection> {
    hydrate_captcha_leases(std::slice::from_ref(&remote_address))
        .await
        .context("Could not load the maker's CAPTCHA reconnect lease")?;
    libp2p::websocket_websys::Transport::default()
        .dial(captcha_dial_address(&remote_address), opts)
        .map_err(|error| anyhow::anyhow!("Could not open the CAPTCHA socket: {error}"))?
        .await
        .context("Could not connect the CAPTCHA socket")
}

fn captcha_dial_address(remote_address: &Multiaddr) -> Multiaddr {
    let CaptchaLeaseAction::Resume(lease) = captcha_lease_action(remote_address) else {
        return remote_address.clone();
    };
    let path = format!("{CAPTCHA_PATH}?lease={lease}");
    remote_address
        .iter()
        .map(|protocol| match protocol {
            Protocol::Ws(current) if current.as_ref() == CAPTCHA_PATH => {
                Protocol::Ws(path.clone().into())
            }
            Protocol::Wss(current) if current.as_ref() == CAPTCHA_PATH => {
                Protocol::Wss(path.clone().into())
            }
            protocol => protocol,
        })
        .collect()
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
    taker: &AdmissionKeys,
    open_socket: OpenLeaseSocket,
) -> Result<()>
where
    C: AsyncRead + AsyncWrite + Unpin,
    E: Emitter + Clone + 'static,
{
    let result = captcha_handshake(connection, emitter, remote_address, taker, open_socket).await;
    match &result {
        Ok(()) => tracing::debug!("The CAPTCHA guard admitted the dial"),
        Err(error) if error.is::<NoCaptchaLease>() => {}
        Err(error) => tracing::warn!(
            reason = captcha_failure(error),
            "The CAPTCHA guard did not admit the dial",
        ),
    }
    result
}

fn captcha_failure(error: &anyhow::Error) -> &'static str {
    if matches!(
        error.downcast_ref::<RejectionReason>(),
        Some(RejectionReason::InvalidLease)
    ) {
        return "invalid lease";
    }
    match error.downcast_ref::<CaptchaError>() {
        Some(CaptchaError::Rejected(_)) => "verification rejected",
        Some(CaptchaError::VerificationTimedOut) => "verification timed out",
        Some(CaptchaError::MakerUnavailable) => "maker unavailable after authorization",
        None => "handshake failed",
    }
}

async fn captcha_handshake<C, E>(
    connection: &mut C,
    emitter: &E,
    remote_address: &Multiaddr,
    taker: &AdmissionKeys,
    open_socket: OpenLeaseSocket,
) -> Result<()>
where
    C: AsyncRead + AsyncWrite + Unpin,
    E: Emitter + Clone + 'static,
{
    let request_id = match receive_control(connection).await? {
        ServerControl::ChallengeOffer { request_id, .. } => request_id,
        ServerControl::Authorized {
            request_id: _,
            lease,
            connection: outcome,
        } => {
            let admission = CaptchaOutcome::Authorized {
                lease,
                connection: outcome,
            };
            return finish_captcha_resume(remote_address, admission).await;
        }
        ServerControl::Rejected {
            request_id: _,
            reason,
        } => {
            return finish_captcha_resume(remote_address, CaptchaOutcome::Rejected { reason }).await
        }
        ServerControl::MethodDeclined { .. } => {
            bail!("The CAPTCHA guard did not start with a challenge")
        }
    };
    hydrate_captcha_leases(std::slice::from_ref(remote_address))
        .await
        .context("Could not load the maker's CAPTCHA reconnect lease")?;
    if matches!(
        captcha_lease_action(remote_address),
        CaptchaLeaseAction::Missing
    ) {
        show_captcha(remote_address, emitter, taker, open_socket);
    }
    send_control(connection, &ClientControl::Cancel { request_id }).await?;
    bail!(NoCaptchaLease)
}

fn show_captcha<E>(
    remote_address: &Multiaddr,
    emitter: &E,
    taker: &AdmissionKeys,
    open_socket: OpenLeaseSocket,
) where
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
    let taker = taker.clone();
    wasm_bindgen_futures::spawn_local(async move {
        let proof = match peer_proof(&taker, &remote_address) {
            Ok(proof) => proof,
            Err(_) => {
                tracing::warn!("Could not prepare the CAPTCHA peer proof");
                return;
            }
        };
        let _ =
            solve_on_lease_socket(remote_address, &emitter, solve, proof, false, open_socket).await;
    });
}

async fn solve_on_lease_socket<E>(
    remote_address: Multiaddr,
    emitter: &E,
    solve: CaptchaSolve,
    proof: PeerProof,
    required: bool,
    open_socket: OpenLeaseSocket,
) -> Result<()>
where
    E: Emitter,
{
    let result = async {
        let mut socket = open_socket(remote_address).await?;
        complete_captcha_solve(&mut socket, emitter, solve, proof, required).await
    }
    .await;
    match &result {
        Ok(()) => tracing::info!("The CAPTCHA guard verified the answer and gave a lease"),
        Err(error) if error.is::<CaptchaCancelled>() => tracing::info!("The CAPTCHA was cancelled"),
        Err(error) => tracing::warn!(reason = captcha_failure(error), "The CAPTCHA step failed"),
    }
    result
}

fn open_lease_socket(remote_address: Multiaddr) -> LocalBoxFuture<'static, Result<LeaseSocket>> {
    async move {
        let dial = dial_captcha_guard(
            remote_address,
            DialOpts {
                role: Endpoint::Dialer,
                port_use: Default::default(),
            },
        );
        let connection = moksha_time::deadline::within(
            "connecting the CAPTCHA socket",
            ENSURE_LEASE_CONNECT_DEADLINE,
            dial,
        )
        .await
        .map_err(|elapsed| anyhow::anyhow!("{elapsed}"))??;
        Ok(Box::new(connection) as LeaseSocket)
    }
    .boxed_local()
}

pub async fn ensure_lease<E>(
    maker: &MakerAddress,
    taker: &AdmissionKeys,
    required: bool,
    emitter: &E,
) -> Result<()>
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
                    .context("The in-flight CAPTCHA attempt was dropped")??;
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
        peer_proof(taker, remote_address)?,
        required,
        open_lease_socket,
    )
    .await
}

async fn complete_captcha_solve<C, E>(
    connection: &mut C,
    emitter: &E,
    solve: CaptchaSolve,
    mut proof: PeerProof,
    required: bool,
) -> Result<()>
where
    C: AsyncRead + AsyncWrite + Unpin,
    E: Emitter,
{
    let offer = moksha_time::deadline::within(
        "the CAPTCHA guard's challenge offer",
        ENSURE_LEASE_CONNECT_DEADLINE,
        receive_control(connection),
    )
    .await
    .map_err(|elapsed| anyhow::anyhow!("{elapsed}"))??;
    let (request_id, timeout_secs, captcha, peer_signature, utxo_proof) = match offer {
        ServerControl::ChallengeOffer {
            request_id,
            timeout_secs,
            captcha,
            peer_signature,
            utxo_proof,
        } => (
            request_id,
            timeout_secs,
            captcha,
            peer_signature,
            utxo_proof,
        ),
        ServerControl::Authorized {
            request_id: _,
            lease,
            connection,
        } => {
            let outcome = CaptchaOutcome::Authorized { lease, connection };
            return finish_without_challenge(solve, outcome).await;
        }
        ServerControl::Rejected {
            request_id: _,
            reason,
        } => {
            return finish_without_challenge(solve, CaptchaOutcome::Rejected { reason }).await;
        }
        ServerControl::MethodDeclined { .. } => {
            bail!("The CAPTCHA guard did not start with a challenge")
        }
    };
    Uuid::parse_str(&request_id).context("The CAPTCHA guard sent an invalid request id")?;
    ensure!(
        timeout_secs <= MAX_CAPTCHA_TIMEOUT_SECS,
        "The CAPTCHA guard asked for a {timeout_secs}s challenge, longer than the supported \
         {MAX_CAPTCHA_TIMEOUT_SECS}s window"
    );
    let started = web_time::Instant::now();
    let mut running = Vec::new();
    let signature = peer_signature.and_then(|offer| {
        match peer_signature_submission(&proof, &request_id, offer) {
            Ok(signature) => signature,
            Err(_) => {
                tracing::warn!("Could not prepare the peer signature");
                None
            }
        }
    });
    let mut pending_offer = utxo_proof;
    let automatic = submit_proofs(
        connection,
        &request_id,
        &mut proof,
        signature,
        &mut pending_offer,
        &mut running,
    );
    if let Some(outcome) = swap_p2p::timer::timeout(Duration::from_secs(timeout_secs), automatic)
        .await
        .context(verification_timed_out())??
    {
        return finish_without_challenge(solve, outcome).await;
    }
    running.push(VerificationMethod::Captcha);
    let timeout_secs = timeout_secs.saturating_sub(started.elapsed().as_secs());
    tracing::info!(
        timeout_secs,
        required,
        other_methods_running = running.len() > 1,
        "The CAPTCHA guard sent a challenge, and the page asks the person",
    );
    let maker_address = proof.address.clone();
    let prompt = ChallengePrompt {
        request_id,
        site_key: captcha.site_key,
        timeout_secs,
        funds: pending_offer.map(|offer| (offer, proof)),
    };
    solve_captcha(
        connection,
        emitter,
        solve,
        &maker_address,
        prompt,
        running,
        required,
    )
    .await
}

async fn submit_proofs<C>(
    connection: &mut C,
    request_id: &str,
    proof: &mut PeerProof,
    mut signature: Option<PeerSignature>,
    funds: &mut Option<UtxoProofOffer>,
    running: &mut Vec<VerificationMethod>,
) -> Result<Option<CaptchaOutcome>>
where
    C: AsyncRead + AsyncWrite + Unpin,
{
    let wait_for_proofs = funds.is_some();
    if signature.is_some() {
        running.push(VerificationMethod::PeerSignature);
    }
    loop {
        let utxos = funds.take().and_then(|offer| {
            proof.keys.funds_updates.mark_unchanged();
            match offer.submission(proof, request_id) {
                Ok(Some(utxos)) => Some(utxos),
                Ok(None) => {
                    *funds = Some(offer);
                    None
                }
                Err(_) => {
                    tracing::warn!("Could not prepare the UTXO proof");
                    None
                }
            }
        });
        let submission = match (utxos, signature.take()) {
            (Some(utxos), peer_signature) => {
                running.push(VerificationMethod::UtxoProof);
                ClientControl::SubmitUtxoProof {
                    request_id: request_id.to_owned(),
                    utxos,
                    peer_signature,
                }
            }
            (None, Some(proof)) => ClientControl::SubmitPeerSignature {
                request_id: request_id.to_owned(),
                proof,
            },
            (None, None) => return Ok(None),
        };
        send_control(connection, &submission).await?;
        while wait_for_proofs && !running.is_empty() {
            let message = receive_control(connection).await?;
            let ServerControl::MethodDeclined {
                request_id: id,
                method,
                ..
            } = message
            else {
                return captcha_outcome(message, request_id).map(Some);
            };
            ensure!(
                id == request_id && running.contains(&method),
                "Unexpected verification decline"
            );
            running.retain(|pending| *pending != method);
        }
        if funds.is_none() || !proof.keys.funds_updates.borrow().has_changed() {
            return Ok(None);
        }
    }
}

async fn solve_captcha<C, E>(
    connection: &mut C,
    emitter: &E,
    solve: CaptchaSolve,
    maker_address: &Multiaddr,
    prompt: ChallengePrompt,
    running: Vec<VerificationMethod>,
    required: bool,
) -> Result<()>
where
    C: AsyncRead + AsyncWrite + Unpin,
    E: Emitter,
{
    let page_request_id = Uuid::new_v4().to_string();
    let completion = CaptchaCompletion::new(emitter, &page_request_id);
    let answer = swap_p2p::timer::timeout(
        Duration::from_secs(prompt.timeout_secs),
        answer_captcha(
            connection,
            emitter,
            &page_request_id,
            maker_address,
            prompt,
            running,
            required,
        ),
    )
    .await
    .context(verification_timed_out())
    .and_then(|result| result);
    let mut persistence = None;
    let result = answer
        .and_then(|answer| finish_captcha_answer(solve, answer))
        .and_then(|(connection, write)| {
            persistence = Some(write);
            connection.into_result()
        });
    let resolution = match &result {
        Err(error) if error.is::<CaptchaCancelled>() => CaptchaResolution::Cancelled,
        Err(error) => CaptchaResolution::Failed(format!("{error:#}")),
        Ok(()) => CaptchaResolution::Verified,
    };
    completion.finish(resolution);
    if let Some(persistence) = persistence {
        persistence.await;
    }
    result
}

fn finish_captcha_answer(
    solve: CaptchaSolve,
    answer: CaptchaOutcome,
) -> Result<(ConnectionOutcome, impl std::future::Future<Output = ()>)> {
    match answer {
        CaptchaOutcome::Cancelled
        | CaptchaOutcome::Rejected {
            reason: RejectionReason::Cancelled,
        } => {
            solve.cancel();
            Err(CaptchaCancelled.into())
        }
        CaptchaOutcome::Authorized { lease, connection } => {
            Ok((connection, solve.authorize(lease)?))
        }
        CaptchaOutcome::Rejected { reason } => Err(reason.into_error()),
    }
}

async fn finish_without_challenge(solve: CaptchaSolve, answer: CaptchaOutcome) -> Result<()> {
    let (connection, persistence) = finish_captcha_answer(solve, answer)?;
    persistence.await;
    connection.into_result()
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
            leases
                .borrow_mut()
                .entry(lease_scope)
                .or_insert(CaptchaLeaseState::Available(lease));
        });
    }

    Ok(())
}

async fn persist_captcha_lease(remote_address: &Multiaddr, lease: String) -> Result<()> {
    validate_captcha_lease(&lease)?;
    let lease_scope = captcha_lease_scope(remote_address);
    let persistence = spawn_captcha_lease_put(lease_scope, lease.clone());
    finish_captcha_solve(remote_address, Ok(Some(lease)));
    await_captcha_lease_cache(persistence, "store").await;
    Ok(())
}

#[cfg(test)]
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
            .or_insert_with(|| watch::channel(0).0)
            .send_modify(|refusals| *refusals += 1);
    });
    let persistence = spawn_captcha_lease_remove(lease_scope);
    await_captcha_lease_cache(persistence, "remove").await;
    Ok(())
}

fn finish_captcha_solve(remote_address: &Multiaddr, result: LeaseResult) {
    let lease_scope = captcha_lease_scope(remote_address);
    let waiters = CAPTCHA_LEASES.with(|leases| {
        let mut leases = leases.borrow_mut();
        let waiters = match leases.remove(&lease_scope) {
            Some(CaptchaLeaseState::Solving(waiters)) => waiters,
            _ => Vec::new(),
        };
        if let Ok(Some(lease)) = &result {
            leases.insert(lease_scope, CaptchaLeaseState::Available(lease.clone()));
        }
        waiters
    });
    for waiter in waiters {
        let _ = waiter.send(result.clone());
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
        let result = moksha_store::cache::get(&captcha_lease_cache_key(&lease_scope))
            .await
            .map_err(Into::into);
        let _ = sender.send(result);
    });
    receiver
}

fn spawn_captcha_lease_put(lease_scope: Multiaddr, lease: String) -> oneshot::Receiver<Result<()>> {
    let (sender, receiver) = oneshot::channel();
    wasm_bindgen_futures::spawn_local(async move {
        let result = moksha_store::cache::put(&captcha_lease_cache_key(&lease_scope), &lease)
            .await
            .map_err(Into::into);
        let _ = sender.send(result);
    });
    receiver
}

fn spawn_captcha_lease_remove(lease_scope: Multiaddr) -> oneshot::Receiver<Result<()>> {
    let (sender, receiver) = oneshot::channel();
    wasm_bindgen_futures::spawn_local(async move {
        let result = moksha_store::cache::remove(&captcha_lease_cache_key(&lease_scope))
            .await
            .map_err(Into::into);
        let _ = sender.send(result);
    });
    receiver
}

async fn await_captcha_lease_cache(operation: oneshot::Receiver<Result<()>>, action: &str) {
    match operation.await {
        Ok(Ok(())) => {}
        Ok(Err(_)) => tracing::warn!("Could not {action} the CAPTCHA reconnect lease"),
        Err(_) => tracing::warn!("The task to {action} the CAPTCHA reconnect lease stopped"),
    }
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

    fn authorize(mut self, lease: String) -> Result<impl std::future::Future<Output = ()>> {
        validate_captcha_lease(&lease)?;
        let persistence = spawn_captcha_lease_put(self.remote_address.clone(), lease.clone());
        finish_captcha_solve(&self.remote_address, Ok(Some(lease)));
        self.finished = true;
        Ok(await_captcha_lease_cache(persistence, "store"))
    }

    fn cancel(mut self) {
        finish_captcha_solve(&self.remote_address, Err(CaptchaCancelled));
        self.finished = true;
    }
}

impl Drop for CaptchaSolve {
    fn drop(&mut self) {
        if !self.finished {
            finish_captcha_solve(&self.remote_address, Ok(None));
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

    fn finish(self, resolution: CaptchaResolution) {
        crate::captcha::finish_captcha(self.emitter, self.request_id, resolution);
    }
}

impl<E: Emitter> Drop for CaptchaCompletion<'_, E> {
    fn drop(&mut self) {
        crate::captcha::finish_captcha(
            self.emitter,
            self.request_id,
            CaptchaResolution::Cancelled,
        );
    }
}

async fn answer_captcha<C, E>(
    connection: &mut C,
    emitter: &E,
    page_request_id: &str,
    maker_address: &Multiaddr,
    prompt: ChallengePrompt,
    mut running: Vec<VerificationMethod>,
    required: bool,
) -> Result<CaptchaOutcome>
where
    C: AsyncRead + AsyncWrite + Unpin,
    E: Emitter,
{
    let (reader, mut writer) = AsyncReadExt::split(connection);
    let messages = futures::stream::unfold(reader, |mut reader| async move {
        let message = receive_control::<_, ServerControl>(&mut reader).await;
        Some((message, reader))
    })
    .fuse();
    let mut messages = std::pin::pin!(messages);
    let challenge = CaptchaChallenge {
        request_id: page_request_id.to_owned(),
        maker_address: maker_address.to_string(),
        site_key: prompt.site_key.clone(),
        timeout_secs: prompt.timeout_secs,
        required,
        other_methods_running: running.len() > 1,
    };
    let captcha = crate::captcha::await_captcha_response(emitter, challenge.clone()).fuse();
    let mut captcha = std::pin::pin!(captcha);
    let funds = async {
        let (offer, proof) = prompt.funds?;
        offer.after_sync(proof, &prompt.request_id).await
    }
    .fuse();
    let mut funds = std::pin::pin!(funds);
    let mut closed = false;
    let mut queued_captcha = None;
    loop {
        futures::select_biased! {
            token = captcha => {
                funds.set(futures::future::Fuse::terminated());
                let Some(token) = token? else {
                    closed = true;
                    running.retain(|method| *method != VerificationMethod::Captcha);
                    crate::captcha::finish_captcha(
                        emitter,
                        page_request_id,
                        CaptchaResolution::Cancelled,
                    );
                    if running.is_empty() || running.contains(&VerificationMethod::UtxoProof) {
                        return cancel_admission(&mut writer, &prompt.request_id).await;
                    }
                    continue;
                };
                let answer = ClientControl::SubmitCaptcha {
                    request_id: prompt.request_id.clone(),
                    token,
                };
                if running.contains(&VerificationMethod::UtxoProof) {
                    queued_captcha = Some(answer);
                } else {
                    send_control(&mut writer, &answer).await?;
                }
            }
            message = messages.select_next_some() => {
                let message = message?;
                let ServerControl::MethodDeclined {
                    request_id,
                    method,
                    reason,
                } = message
                else {
                    return captcha_outcome(message, &prompt.request_id);
                };
                ensure!(
                    request_id == prompt.request_id,
                    "The verification decline request id did not match"
                );
                tracing::info!(
                    ?method,
                    ?reason,
                    "The maker declined a verification method",
                );
                running.retain(|running| *running != method);
                if method == VerificationMethod::UtxoProof {
                    if let Some(answer) = queued_captcha.take() {
                        send_control(&mut writer, &answer).await?;
                    }
                }
                if method == VerificationMethod::Captcha {
                    crate::captcha::finish_captcha(
                        emitter,
                        page_request_id,
                        CaptchaResolution::Failed(format!(
                            "The maker declined the CAPTCHA: {reason}"
                        )),
                    );
                    captcha.set(futures::future::Fuse::terminated());
                }
                if challenge.other_methods_running && running == [VerificationMethod::Captcha] {
                    crate::captcha::update_captcha(
                        emitter,
                        CaptchaChallenge {
                            other_methods_running: false,
                            ..challenge.clone()
                        },
                    );
                }
                if running.is_empty() && closed {
                    return cancel_admission(&mut writer, &prompt.request_id).await;
                }
                ensure!(
                    !running.is_empty(),
                    CaptchaError::Rejected("The maker declined every verification method".into())
                );
            }
            submission = funds => {
                if let Some(submission) = submission {
                    send_control(&mut writer, &submission).await?;
                    running.push(VerificationMethod::UtxoProof);
                }
            }
        }
    }
}

async fn cancel_admission<W>(writer: &mut W, request_id: &str) -> Result<CaptchaOutcome>
where
    W: AsyncWrite + Unpin,
{
    if let Err(error) = send_control(
        writer,
        &ClientControl::Cancel {
            request_id: request_id.to_owned(),
        },
    )
    .await
    {
        tracing::debug!(%error, "Could not send cancellation to the guard");
    }
    Ok(CaptchaOutcome::Cancelled)
}

fn peer_proof(taker: &AdmissionKeys, remote_address: &Multiaddr) -> Result<PeerProof> {
    let maker = remote_address
        .iter()
        .find_map(|protocol| match protocol {
            Protocol::P2p(peer_id) => Some(peer_id),
            _ => None,
        })
        .context("The guarded address does not name the maker's peer id")?;
    Ok(PeerProof {
        keys: taker.clone(),
        maker,
        address: remote_address.clone(),
    })
}

fn peer_signature_submission(
    proof: &PeerProof,
    request_id: &str,
    offer: PeerSignatureOffer,
) -> Result<Option<PeerSignature>> {
    if offer.maker_peer_id != proof.maker.to_string() {
        tracing::warn!("The guard asked for a peer signature for another maker");
        return Ok(None);
    }
    let nonce = <[u8; 32]>::from_hex(&offer.nonce)
        .context("The peer signature challenge nonce is invalid")?;
    let signature = proof
        .keys
        .identity
        .sign(&peer_signature_payload(
            &proof.maker,
            request_id,
            &nonce,
            offer.expires_at,
        )?)
        .context("Could not sign the peer signature challenge")?;
    Ok(Some(PeerSignature {
        public_key: BASE64URL_NOPAD.encode(&proof.keys.identity.public().encode_protobuf()),
        signature: BASE64URL_NOPAD.encode(&signature),
    }))
}

fn peer_signature_payload(
    maker: &PeerId,
    request_id: &str,
    nonce: &[u8; 32],
    expires_at: u64,
) -> Result<Vec<u8>> {
    let maker = maker.to_bytes();
    let mut payload = PEER_SIGNATURE_DOMAIN.to_vec();
    payload.push(0);
    payload.push(u8::try_from(maker.len()).context("The maker peer id is too long")?);
    payload.extend_from_slice(&maker);
    payload.push(u8::try_from(request_id.len()).context("The request id is too long")?);
    payload.extend_from_slice(request_id.as_bytes());
    payload.extend_from_slice(nonce);
    payload.extend_from_slice(&expires_at.to_be_bytes());
    Ok(payload)
}

fn captcha_outcome(message: ServerControl, expected_request_id: &str) -> Result<CaptchaOutcome> {
    match message {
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
        ServerControl::ChallengeOffer { .. } => bail!("The CAPTCHA guard sent a second challenge"),
        ServerControl::MethodDeclined { .. } => {
            bail!("The CAPTCHA guard sent an unexpected verification message")
        }
    }
}

async fn send_control<C: AsyncWrite + Unpin, T: Serialize>(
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

async fn receive_control<C: AsyncRead + Unpin, T: for<'de> Deserialize<'de>>(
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
