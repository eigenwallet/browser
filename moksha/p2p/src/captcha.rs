use anyhow::{bail, ensure, Context as _, Result};
use core::time::Duration;
use futures::channel::oneshot;
use moksha_protocol::{CaptchaChallenge, CaptchaFinished, CaptchaResolution, Emitter, EngineEvent};
use std::cell::RefCell;
use std::collections::HashMap;

#[cfg(test)]
mod tests;

struct PendingCaptcha {
    response: Option<oneshot::Sender<Option<String>>>,
}

struct PendingCaptchas(RefCell<HashMap<String, PendingCaptcha>>);

impl PendingCaptchas {
    fn new() -> Self {
        Self(RefCell::new(HashMap::new()))
    }

    fn park(&self, request_id: String) -> oneshot::Receiver<Option<String>> {
        let (response, answer) = oneshot::channel();
        self.0.borrow_mut().insert(
            request_id,
            PendingCaptcha {
                response: Some(response),
            },
        );
        answer
    }

    fn response(&self, request_id: &str) -> Option<oneshot::Sender<Option<String>>> {
        self.0.borrow_mut().get_mut(request_id)?.response.take()
    }

    fn finish(&self, request_id: &str) -> bool {
        self.0.borrow_mut().remove(request_id).is_some()
    }

    fn unanswered(&self, request_id: &str) -> bool {
        self.0
            .borrow()
            .get(request_id)
            .is_some_and(|pending| pending.response.is_some())
    }
}

thread_local! {
    static PENDING_CAPTCHAS: PendingCaptchas = PendingCaptchas::new();
}

pub fn resolve_captcha(request_id: &str, token: Option<String>) -> Result<()> {
    if let Some(token) = token.as_ref() {
        ensure!(!token.trim().is_empty(), "The CAPTCHA token is empty");
        ensure!(token.len() <= 8 * 1024, "The CAPTCHA token is too large");
    }
    let Some(responder) = PENDING_CAPTCHAS.with(|pending| pending.response(request_id)) else {
        return Ok(());
    };
    let _ = responder.send(token);
    Ok(())
}

pub(crate) async fn await_captcha_response<E: Emitter>(
    emitter: &E,
    challenge: CaptchaChallenge,
) -> Result<Option<String>> {
    let timeout_secs = challenge.timeout_secs;
    ensure!(
        !challenge.site_key.is_empty(),
        "The CAPTCHA site key is empty"
    );
    ensure!(
        challenge.site_key.len() <= 128,
        "The CAPTCHA site key is too large"
    );
    ensure!(
        challenge
            .site_key
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || character == '-'),
        "The CAPTCHA site key is invalid"
    );
    if !(1..=crate::transport::MAX_CAPTCHA_TIMEOUT_SECS).contains(&timeout_secs) {
        bail!("The CAPTCHA timeout is outside the supported range");
    }

    let answer = PENDING_CAPTCHAS.with(|pending| pending.park(challenge.request_id.clone()));
    emitter.emit(EngineEvent::CaptchaChallenge(challenge));

    let response = swap_p2p::timer::timeout(Duration::from_secs(timeout_secs), answer).await;
    response
        .map_err(|_| CaptchaAnswerError::CaptchaTimedOut)?
        .context("The CAPTCHA challenge was dropped")
}

pub(crate) fn update_captcha<E: Emitter>(emitter: &E, challenge: CaptchaChallenge) {
    if !PENDING_CAPTCHAS.with(|pending| pending.unanswered(&challenge.request_id)) {
        return;
    }
    emitter.emit(EngineEvent::CaptchaChallenge(challenge));
}

pub(crate) fn finish_captcha<E: Emitter>(
    emitter: &E,
    request_id: &str,
    resolution: CaptchaResolution,
) {
    if !PENDING_CAPTCHAS.with(|pending| pending.finish(request_id)) {
        return;
    }

    emitter.emit(EngineEvent::CaptchaFinished(CaptchaFinished {
        request_id: request_id.to_owned(),
        resolution,
    }));
}

#[derive(Debug, thiserror::Error)]
pub enum CaptchaAnswerError {
    #[error("The CAPTCHA challenge timed out")]
    CaptchaTimedOut,
}
