use super::{stop_on_captcha_cancel, until_cancelled};
use crate::swap_drivers::DriverExit;
use anyhow::{bail, Context, Result};
use moksha_p2p::transport;
use moksha_protocol::Emitter;
use std::sync::{Arc, Mutex};
use swap_bob::progress::TauriSwapProgressEvent;
use swap_bob::SwapProgressEmitter;
use uuid::Uuid;

#[derive(Clone, Default)]
struct ProgressRecorder(Arc<Mutex<Vec<TauriSwapProgressEvent>>>);

impl Emitter for ProgressRecorder {
    fn emit(&self, _event: moksha_protocol::EngineEvent) {}
}

#[async_trait::async_trait]
impl SwapProgressEmitter for ProgressRecorder {
    fn emit_swap_progress_event(&self, _swap_id: Uuid, event: TauriSwapProgressEvent) {
        self.0.lock().expect("the recorder lock").push(event);
    }

    async fn request_bitcoin_approval(
        &self,
        _details: swap_bob::progress::LockBitcoinDetails,
        _timeout_secs: u64,
    ) -> Result<bool> {
        bail!("The test does not answer approvals")
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_cancelled_captcha_stops_the_driver_as_cancelled() {
    let emitter = ProgressRecorder::default();
    let (_cancel, cancellation) = crate::swap_drivers::test_cancellation();
    let (cancellation, _retry) = cancellation.into_parts();

    let exit = until_cancelled(Uuid::nil(), cancellation, &emitter, async {
        Err(anyhow::Error::from(transport::CaptchaCancelled)).context("Could not admit the maker")
    })
    .await
    .expect("a cancelled CAPTCHA should not fail the driver");

    assert_eq!(exit, DriverExit::Cancelled);
    assert!(matches!(
        emitter.0.lock().expect("the recorder lock").as_slice(),
        [TauriSwapProgressEvent::ReleasedEvent { .. }]
    ));
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn a_cancelled_captcha_is_not_retried() {
    let cancelled = stop_on_captcha_cancel(backoff::Error::transient(
        anyhow::Error::from(transport::CaptchaCancelled).context("Could not resume"),
    ));
    assert!(matches!(cancelled, backoff::Error::Permanent(_)));

    let failed = stop_on_captcha_cancel(backoff::Error::transient(anyhow::anyhow!(
        "The maker did not answer"
    )));
    assert!(matches!(failed, backoff::Error::Transient { .. }));
}
