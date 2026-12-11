use anyhow::{anyhow, bail, Context as _, Result};
use bip39::Mnemonic;
use core::time::Duration;
use futures::channel::oneshot;
use moksha_protocol::{
    BitcoinWithdrawDetails, BitcoinWithdrawDiscardReason, BitcoinWithdrawRequest,
    BitcoinWithdrawStep, Emitter, EngineEvent, LockBitcoinApproval, SwapSetupErrorKind,
    SwapStartContext, SwapStartRequest, SwapStartResponse, SwapStartStep, WalletSetupRequest,
    WalletSetupResponse, WalletSetupStep,
};
use std::cell::RefCell;
use std::collections::HashMap;
use swap_bob::progress::LockBitcoinDetails;
use tracing::{Instrument, Span};
use uuid::Uuid;

struct Pending<T, S = ()>(RefCell<HashMap<String, (oneshot::Sender<T>, S)>>);

impl<T, S> Pending<T, S> {
    fn new() -> Self {
        Self(RefCell::new(HashMap::new()))
    }

    fn park(&self, request_id: String, secret: S) -> oneshot::Receiver<T> {
        let (responder, answer) = oneshot::channel();
        self.0.borrow_mut().insert(request_id, (responder, secret));

        answer
    }

    fn take(&self, request_id: &str) -> Option<oneshot::Sender<T>> {
        self.0
            .borrow_mut()
            .remove(request_id)
            .map(|(responder, _secret)| responder)
    }

    fn secret<R>(&self, request_id: &str, read: impl FnOnce(&S) -> R) -> Option<R> {
        self.0
            .borrow()
            .get(request_id)
            .map(|(_responder, secret)| read(secret))
    }
}

thread_local! {
    static PENDING_APPROVALS: Pending<bool> = Pending::new();
    static PENDING_SETUP: Pending<WalletSetupResponse, Option<Mnemonic>> = Pending::new();
    static PENDING_SWAP_START: Pending<SwapStartResponse> = Pending::new();
    static PENDING_WITHDRAWALS: Pending<bool> = Pending::new();
}

pub(crate) fn resolve_approval(request_id: &str, accept: bool) -> Result<()> {
    let responder = PENDING_APPROVALS
        .with(|pending| pending.take(request_id))
        .with_context(|| format!("No approval is pending under {request_id}"))?;

    responder
        .send(accept)
        .map_err(|_| anyhow!("The engine had already stopped waiting for approval {request_id}"))
}

pub(crate) fn resolve_setup(request_id: &str, response: WalletSetupResponse) -> Result<()> {
    let responder = PENDING_SETUP
        .with(|pending| pending.take(request_id))
        .with_context(|| format!("No wallet-setup step is pending under {request_id}"))?;

    responder
        .send(response)
        .map_err(|_| anyhow!("The engine had already stopped waiting for setup step {request_id}"))
}

pub(crate) fn setup_seed(request_id: &str) -> Result<String> {
    PENDING_SETUP
        .with(|pending| pending.secret(request_id, |seed| seed.as_ref().map(Mnemonic::to_string)))
        .with_context(|| format!("No wallet-setup step is pending under {request_id}"))?
        .with_context(|| format!("The wallet-setup step {request_id} shows no seed"))
}

pub(crate) fn resolve_swap_start(request_id: &str, response: SwapStartResponse) -> Result<()> {
    let responder = PENDING_SWAP_START
        .with(|pending| pending.take(request_id))
        .with_context(|| format!("No swap-start step is pending under {request_id}"))?;

    responder.send(response).map_err(|_| {
        anyhow!("The engine had already stopped waiting for swap-start step {request_id}")
    })
}

pub(crate) async fn await_swap_start_approval<E: Emitter>(
    emitter: &E,
    flow_id: &str,
    details: LockBitcoinDetails,
    context: SwapStartContext,
    timeout_secs: u64,
) -> Result<bool> {
    let swap_id = details.swap_id;
    let request_id = Uuid::new_v4().to_string();
    let expiration_ts = moksha_time::now_secs() + timeout_secs;
    let step = SwapStartStep::Approve {
        details: details.clone(),
        context: context.clone(),
        expiration_ts,
        answer: None,
    };
    let answer = PENDING_SWAP_START.with(|pending| pending.park(request_id.clone(), ()));

    emitter.emit(EngineEvent::SwapStart(SwapStartRequest {
        flow_id: flow_id.to_owned(),
        request_id: Some(request_id.clone()),
        step: step.clone(),
        answered: false,
    }));

    let response = swap_p2p::timer::timeout(Duration::from_secs(timeout_secs), answer).await;

    PENDING_SWAP_START.with(|pending| pending.take(&request_id));

    let approved = matches!(response, Ok(Ok(SwapStartResponse::Approval(true))));
    let accept = approved && wallet_is_durable(swap_id).await;

    emitter.emit(EngineEvent::SwapStart(SwapStartRequest {
        flow_id: flow_id.to_owned(),
        request_id: Some(request_id),
        step: SwapStartStep::Approve {
            details,
            context,
            expiration_ts,
            answer: Some(accept),
        },
        answered: true,
    }));

    match response {
        Ok(Ok(_)) if approved => Ok(accept),
        Ok(Ok(_)) => {
            crate::setup_error::record_stop_before_lock(swap_id, None);
            Ok(false)
        }
        Ok(Err(_dropped)) => bail!("The swap-start approval was dropped without an answer"),
        Err(_elapsed) => {
            crate::setup_error::record_stop_before_lock(
                swap_id,
                Some(SwapSetupErrorKind::OfferExpired),
            );
            Ok(false)
        }
    }
}

pub(crate) fn resolve_withdraw(request_id: &str, accept: bool) -> Result<()> {
    let responder = PENDING_WITHDRAWALS
        .with(|pending| pending.take(request_id))
        .with_context(|| format!("No withdrawal is pending under {request_id}"))?;

    responder.send(accept).map_err(|_| {
        anyhow!("The Wasm engine had already stopped waiting for withdrawal {request_id}")
    })
}

pub(crate) async fn await_withdraw_confirmation<E: Emitter>(
    emitter: &E,
    flow_id: Uuid,
    details: BitcoinWithdrawDetails,
    timeout: Duration,
) -> Result<Result<(), BitcoinWithdrawDiscardReason>> {
    let request_id = Uuid::new_v4().to_string();
    let answer = PENDING_WITHDRAWALS.with(|pending| pending.park(request_id.clone(), ()));

    emitter.emit(EngineEvent::BitcoinWithdraw(BitcoinWithdrawRequest {
        flow_id: flow_id.to_string(),
        step: BitcoinWithdrawStep::Confirm {
            request_id: request_id.clone(),
            details,
        },
    }));

    let response = swap_p2p::timer::timeout(timeout, answer).await;

    PENDING_WITHDRAWALS.with(|pending| pending.take(&request_id));

    match response {
        Ok(Ok(true)) => Ok(Ok(())),
        Ok(Ok(false)) => Ok(Err(BitcoinWithdrawDiscardReason::Rejected)),
        Ok(Err(_dropped)) => bail!("The withdrawal confirmation was dropped without an answer"),
        Err(_elapsed) => Ok(Err(BitcoinWithdrawDiscardReason::TimedOut)),
    }
}

pub(crate) async fn await_setup_response<E: Emitter>(
    emitter: &E,
    step: WalletSetupStep,
    seed: Option<Mnemonic>,
) -> Result<WalletSetupResponse> {
    let request_id = Uuid::new_v4().to_string();
    let answer = PENDING_SETUP.with(|pending| pending.park(request_id.clone(), seed));
    let _parked = ParkedSetup(&request_id);

    tracing::info!(target: "moksha_engine", %request_id, ?step, "Waiting for the user to answer a wallet-setup step");

    emitter.emit(EngineEvent::WalletSetup(WalletSetupRequest {
        request_id: request_id.clone(),
        step: step.clone(),
        answered: false,
    }));

    let response = answer.await.map_err(|_dropped| {
        anyhow!("The wallet-setup step {request_id} was dropped without an answer")
    })?;

    tracing::info!(target: "moksha_engine", %request_id, ?response, "The user answered a wallet-setup step");

    emitter.emit(EngineEvent::WalletSetup(WalletSetupRequest {
        request_id: request_id.clone(),
        step,
        answered: true,
    }));

    Ok(response)
}

struct ParkedSetup<'a>(&'a str);

impl Drop for ParkedSetup<'_> {
    fn drop(&mut self) {
        PENDING_SETUP.with(|pending| pending.take(self.0));
    }
}

pub(crate) async fn await_bitcoin_approval<E: Emitter>(
    emitter: &E,
    details: LockBitcoinDetails,
    timeout_secs: u64,
) -> Result<bool> {
    let swap_id = details.swap_id;
    let request_id = Uuid::new_v4().to_string();
    let expiration_ts = moksha_time::now_secs() + timeout_secs;
    let answer = PENDING_APPROVALS.with(|pending| pending.park(request_id.clone(), ()));

    tracing::info!(
        target: "moksha_engine",
        %request_id,
        btc_lock_amount = %details.btc_lock_amount,
        btc_network_fee = %details.btc_network_fee,
        xmr_receive_amount = %details.xmr_receive_amount,
        btc_amnesty_amount = %details.btc_amnesty_amount,
        has_full_refund_signature = details.has_full_refund_signature,
        "Waiting for the user to approve the Bitcoin lock; the amnesty amount is only refundable \
         with the maker's cooperation",
    );

    emitter.emit(EngineEvent::LockBitcoinApproval(LockBitcoinApproval {
        request_id: request_id.clone(),
        details: details.clone(),
        expiration_ts,
        answer: None,
    }));

    let response = swap_p2p::timer::timeout(Duration::from_secs(timeout_secs), answer).await;

    PENDING_APPROVALS.with(|pending| pending.take(&request_id));

    let approved = matches!(response, Ok(Ok(true)));
    let accept = approved && wallet_is_durable(swap_id).await;
    tracing::info!(target: "moksha_engine", %request_id, accept, "Resolved the Bitcoin lock approval");

    emitter.emit(EngineEvent::LockBitcoinApproval(LockBitcoinApproval {
        request_id,
        details,
        expiration_ts,
        answer: Some(accept),
    }));

    match response {
        Ok(Ok(true)) => Ok(accept),
        Ok(Ok(false)) => {
            crate::setup_error::record_stop_before_lock(swap_id, None);
            Ok(false)
        }
        Ok(Err(_dropped)) => bail!("The approval request was dropped without an answer"),
        Err(_elapsed) => {
            crate::setup_error::record_stop_before_lock(
                swap_id,
                Some(SwapSetupErrorKind::OfferExpired),
            );
            Ok(false)
        }
    }
}

async fn wallet_is_durable(swap_id: Uuid) -> bool {
    let (reply, written) = oneshot::channel();
    wasm_bindgen_futures::spawn_local(
        async move {
            let durable = async {
                crate::storage::active_wallet()?.ensure_durable().await?;
                Ok::<(), anyhow::Error>(())
            }
            .await;
            let _ = reply.send(durable);
        }
        .instrument(Span::current()),
    );
    let durable = written
        .await
        .context("The wallet durability check stopped without a result")
        .and_then(|durable| durable);
    let Err(error) = durable else {
        return true;
    };
    tracing::error!(
        target: "moksha_engine",
        %swap_id,
        error = format!("{error:#}"),
        "Denied the Bitcoin lock, because the wallet storage refuses writes",
    );
    crate::setup_error::record_stop_before_lock(
        swap_id,
        Some(SwapSetupErrorKind::StorageNotDurable),
    );
    false
}

#[cfg(test)]
mod tests;
