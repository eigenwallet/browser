//! Retry utilities with exponential backoff.

use std::{fmt::Debug, future::Future, time::Duration};

use backoff::backoff::Backoff as _;

pub struct Backoff(backoff::ExponentialBackoff);

impl Backoff {
    pub fn new() -> Self {
        let inner = backoff::ExponentialBackoff {
            initial_interval: Duration::from_secs(1),
            max_interval: Duration::from_secs(60),
            max_elapsed_time: None,
            ..Default::default()
        };
        Self(inner)
    }

    /// Reset the backoff to its initial state.
    ///
    /// Call this after a successful operation so that subsequent failures
    /// start from the initial interval rather than continuing from where
    /// a previous failure sequence left off.
    pub fn reset(&mut self) {
        self.0.reset();
    }

    pub async fn sleep_on_error(&mut self, err: &impl Debug, msg: &'static str) {
        let retry_after = self.0.next_backoff().expect("backoff never exhausts");

        tracing::warn!(
            error = ?err,
            retry_after_secs = retry_after.as_secs(),
            "{msg}"
        );

        crate::util::sleep(retry_after).await;
    }
}

impl Default for Backoff {
    fn default() -> Self {
        Self::new()
    }
}

/// Run an operation, optionally retrying transient failures with exponential backoff.
///
/// When `inner_retry` is `Some`, every error returned by `operation` is treated
/// as transient and retried according to the exponential-backoff policy until it
/// gives up, at which point the final error is returned.
/// When `None`, `operation` is attempted exactly once and any error is returned immediately.
pub async fn with_retry<T, E, F, Fut>(
    inner_retry: Option<backoff::ExponentialBackoff>,
    description: &'static str,
    mut operation: F,
) -> Result<T, E>
where
    E: Debug,
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<T, E>>,
{
    retry(inner_retry, description, || {
        let attempt = operation();
        async move { attempt.await.map_err(backoff::Error::transient) }
    })
    .await
}

pub async fn retry<T, E, F, Fut>(
    inner_retry: Option<backoff::ExponentialBackoff>,
    description: &'static str,
    mut operation: F,
) -> Result<T, E>
where
    E: Debug,
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<T, backoff::Error<E>>>,
{
    let mut inner_retry = inner_retry;

    loop {
        let (err, retry_after) = match operation().await {
            Ok(value) => return Ok(value),
            Err(backoff::Error::Permanent(err)) => return Err(err),
            Err(backoff::Error::Transient { err, retry_after }) => (err, retry_after),
        };

        let Some(backoff) = inner_retry.as_mut() else {
            return Err(err);
        };
        let Some(retry_after) = retry_after.or_else(|| backoff.next_backoff()) else {
            return Err(err);
        };

        tracing::warn!(
            error = ?err,
            retry_after_secs = retry_after.as_secs(),
            "{description} failed; retrying"
        );

        crate::util::sleep(retry_after).await;
    }
}
