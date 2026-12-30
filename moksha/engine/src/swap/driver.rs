use super::{PreparedSwap, Session};
use crate::open_wallet;
use crate::swap_drivers::{DriverCancellation, DriverExit, DriverRetryControl};
use anyhow::{bail, Context, Result};
use futures::channel::oneshot;
use futures::future::LocalBoxFuture;
use futures::{FutureExt, TryFutureExt};
use moksha_p2p::transport;
use moksha_protocol::Emitter;
use std::cell::RefCell;
use std::future::Future;
use std::rc::Rc;
use std::sync::Arc;
use std::time::Duration;
use swap_bob::apollo::ApolloKeys;
use swap_bob::{EventLoopHandle, SwapProgressEmitter};
use swap_machine::bob::BobState;
use uuid::Uuid;

struct SwapRetryWait<E> {
    swap_id: Uuid,
    control: DriverRetryControl,
    emitter: E,
}

#[derive(Clone, Default)]
pub(super) struct SwapHandleRelease {
    handle: Rc<RefCell<Option<EventLoopHandle>>>,
}

impl SwapHandleRelease {
    pub(super) fn install(&self, handle: EventLoopHandle, swap_id: Uuid) -> Result<()> {
        let mut slot = self.handle.borrow_mut();
        anyhow::ensure!(
            slot.is_none(),
            "Swap {swap_id} already has an event-loop handle awaiting release"
        );
        slot.replace(handle);
        Ok(())
    }

    pub(super) async fn release(&self, swap_id: Uuid) {
        let handle = self.handle.borrow_mut().take();
        let Some(mut handle) = handle else {
            return;
        };
        handle.release_swap_handle(swap_id).await;
    }
}

impl<E> swap_bob::retry::RetryWait for SwapRetryWait<E>
where
    E: SwapProgressEmitter + Clone + 'static,
{
    fn wait(
        &mut self,
        duration: Duration,
    ) -> LocalBoxFuture<'_, Result<swap_bob::retry::RetryDirective>> {
        async move {
            let deadline = retry_deadline_ms(duration)?;
            let swap_id = self.swap_id;
            let emitter = self.emitter.clone();
            self.control
                .wait(duration, move |retry_id| {
                    emitter.emit_swap_progress_event(
                        swap_id,
                        swap_bob::progress::TauriSwapProgressEvent::retrying(
                            deadline,
                            retry_id.to_string(),
                        ),
                    );
                })
                .await?;
            Ok(swap_bob::retry::RetryDirective::Retry)
        }
        .boxed_local()
    }
}

async fn until_cancelled<E, F>(
    swap_id: Uuid,
    mut cancellation: oneshot::Receiver<()>,
    emitter: &E,
    operation: F,
) -> Result<DriverExit>
where
    E: Emitter + SwapProgressEmitter + Clone,
    F: Future<Output = Result<()>>,
{
    futures::pin_mut!(operation);

    let exit = futures::select_biased! {
        outcome = operation.fuse() => match outcome {
            Ok(()) => DriverExit::Completed,
            Err(error) if error.is::<transport::CaptchaCancelled>() => DriverExit::Cancelled,
            Err(error) => return Err(error),
        },
        signal = (&mut cancellation).fuse() => {
            signal.context("The swap-driver actor dropped the cancellation sender")?;
            DriverExit::Cancelled
        }
    };

    if exit == DriverExit::Cancelled {
        emitter.emit_swap_progress_event(
            swap_id,
            swap_bob::progress::TauriSwapProgressEvent::Released,
        );
    }
    Ok(exit)
}

fn stop_on_captcha_cancel(error: backoff::Error<anyhow::Error>) -> backoff::Error<anyhow::Error> {
    match error {
        backoff::Error::Transient { err, .. } if err.is::<transport::CaptchaCancelled>() => {
            backoff::Error::permanent(err)
        }
        error => error,
    }
}

fn retry_deadline_ms(duration: Duration) -> Result<u64> {
    let now_micros = moksha_time::now_micros();
    anyhow::ensure!(
        now_micros >= 0,
        "The browser clock is before the Unix epoch"
    );
    let now_ms = u64::try_from(now_micros / 1_000)
        .context("The browser clock cannot be represented in milliseconds")?;
    let delay_ms = u64::try_from(duration.as_millis())
        .context("The retry delay cannot be represented in milliseconds")?;
    now_ms
        .checked_add(delay_ms)
        .context("The retry deadline exceeds the Unix timestamp range")
}

pub(super) async fn run_retrying<E, F>(
    swap_id: Uuid,
    cancellation: DriverCancellation,
    emitter: &E,
    operation: F,
) -> Result<DriverExit>
where
    E: Emitter + SwapProgressEmitter + Clone + 'static,
    F: FnMut(
        SwapHandleRelease,
    ) -> LocalBoxFuture<'static, Result<(), backoff::Error<anyhow::Error>>>,
{
    const RETRY_INITIAL_INTERVAL: Duration = Duration::from_secs(1);
    const RETRY_MAX_INTERVAL: Duration = Duration::from_secs(60);

    let (cancellation, retry_control) = cancellation.into_parts();
    let mut wait = SwapRetryWait {
        swap_id,
        control: retry_control,
        emitter: emitter.clone(),
    };
    let releases = SwapHandleRelease::default();
    let attempt_releases = releases.clone();
    let mut operation = operation;
    let retrying = async move {
        let outcome = swap_bob::retry::retry_with_wait(
            "Run browser taker swap",
            move || operation(attempt_releases.clone()).map_err(stop_on_captcha_cancel),
            RETRY_INITIAL_INTERVAL,
            RETRY_MAX_INTERVAL,
            &mut wait,
        )
        .await?;
        let swap_bob::retry::RetryOutcome::Succeeded(()) = outcome else {
            bail!("The browser retry wait stopped without driver cancellation");
        };
        Ok(())
    };

    let document = crate::storage::active_wallet()?;
    let outcome = until_cancelled(swap_id, cancellation, emitter, retrying).await;
    document.wait_for_writes().await;
    releases.release(swap_id).await;
    outcome
}

pub(super) fn finish_driver_run(swap_id: Uuid, state: BobState) {
    use crate::setup_error::{record_stop_before_lock, take_stop_before_lock};

    if !matches!(state, BobState::SafelyAborted) {
        tracing::info!(target: "moksha_engine", %state, "Swap state machine finished");
        take_stop_before_lock(&swap_id);
        return;
    }
    let kind = take_stop_before_lock(&swap_id)
        .unwrap_or(Some(moksha_protocol::SwapSetupErrorKind::SetupInterrupted));
    tracing::info!(target: "moksha_engine", ?kind, "Swap stopped before Bitcoin lock");
    record_stop_before_lock(swap_id, kind);
}

pub(super) fn driver_swap(
    session: Session,
    event_loop_handle: swap_bob::SwapEventLoopHandle,
    swap_id: Uuid,
    prepared: PreparedSwap,
    event_emitter: Option<Arc<dyn SwapProgressEmitter>>,
) -> Result<swap_bob::Swap> {
    let Session {
        db,
        wallet,
        env_config,
        ..
    } = session;
    let keys = open_wallet::apollo_keys()?;

    Ok(swap_bob::Swap {
        state: prepared.state,
        event_loop_handle,
        db,
        bitcoin_wallet: wallet,
        monero_wallet: prepared.monero_wallet,
        env_config,
        id: swap_id,
        monero_receive_pool: prepared.monero_receive_pool,
        secret_keys: keys.swap_secret_keys(swap_id),
        apollo_encryption_key: keys.apollo_encryption_key(),
        event_emitter,
        apollo: Some(crate::apollo::handle()),
    })
}

#[cfg(test)]
mod tests;
