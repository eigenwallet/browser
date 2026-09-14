use anyhow::Context;
use backoff::backoff::Backoff;
use backoff::future::{Retry, Sleeper};
use backoff::{Error, Notify};
use futures::future::LocalBoxFuture;
use futures_timer::Delay;
use std::future::Future;
use std::time::Duration;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RetryDirective {
    Retry,
    Stop,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RetryOutcome<T> {
    Succeeded(T),
    Stopped,
}

pub trait RetryWait {
    fn wait(&mut self, duration: Duration) -> LocalBoxFuture<'_, anyhow::Result<RetryDirective>>;
}

struct TimerSleeper;

impl Sleeper for TimerSleeper {
    type Sleep = Delay;

    fn sleep(&self, dur: Duration) -> Self::Sleep {
        Delay::new(dur)
    }
}

pub(crate) fn retry_notify<I, E, Op, Fut, B, N>(
    mut backoff: B,
    operation: Op,
    notify: N,
) -> Retry<impl Sleeper, B, N, Op, Fut>
where
    B: Backoff,
    Op: FnMut() -> Fut,
    Fut: Future<Output = Result<I, Error<E>>>,
    N: Notify<E>,
{
    backoff.reset();
    Retry::new(TimerSleeper, backoff, notify, operation)
}

pub(crate) fn never_give_up(max_interval: Duration) -> backoff::ExponentialBackoff {
    create_retry_config(max_interval, None)
}

pub(crate) fn give_up_eventually(
    max_interval: Duration,
    max_elapsed_time: Duration,
) -> backoff::ExponentialBackoff {
    create_retry_config(max_interval, max_elapsed_time)
}

fn create_retry_config(
    max_interval: Duration,
    max_elapsed_time: impl Into<Option<Duration>>,
) -> backoff::ExponentialBackoff {
    backoff::ExponentialBackoffBuilder::new()
        .with_max_interval(max_interval)
        .with_max_elapsed_time(max_elapsed_time.into())
        .build()
}

pub async fn retry<T, F, Fut>(
    description: &str,
    mut op: F,
    max_elapsed_time: impl Into<Option<Duration>>,
    max_interval: impl Into<Option<Duration>>,
) -> Result<T, anyhow::Error>
where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<T, backoff::Error<anyhow::Error>>>,
{
    static DEFAULT_MAX_INTERVAL: Duration = Duration::from_secs(15);

    let max_interval = max_interval.into().unwrap_or(DEFAULT_MAX_INTERVAL);

    let mut backoff = backoff::ExponentialBackoffBuilder::new()
        .with_max_elapsed_time(max_elapsed_time.into())
        .with_max_interval(max_interval)
        .build();

    loop {
        let err = match op().await {
            Ok(v) => return Ok(v),
            Err(err) => err,
        };

        let (err, next) = match err {
            backoff::Error::Permanent(err) => {
                tracing::error!(
                    "Failed operation `{}` with permanent error: {:#?}, we will not retry",
                    description,
                    err
                );
                return Err(err);
            }
            backoff::Error::Transient { err, retry_after } => {
                match retry_after.or_else(|| backoff.next_backoff()) {
                    Some(next) => (err, next),
                    None => {
                        tracing::error!(
                            "Failed operation `{}` with error: {:#?}, no more retries left",
                            description,
                            err
                        );
                        return Err(err);
                    }
                }
            }
        };

        tracing::warn!(
            "Failed operation `{}` with error: {:#?}, retrying in {} seconds",
            description,
            err,
            next.as_secs()
        );

        Delay::new(next).await;
    }
}

pub async fn retry_with_wait<T, F, Fut, W>(
    description: &str,
    mut op: F,
    initial_interval: Duration,
    max_interval: Duration,
    wait: &mut W,
) -> Result<RetryOutcome<T>, anyhow::Error>
where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<T, backoff::Error<anyhow::Error>>>,
    W: RetryWait,
{
    let mut backoff = backoff::ExponentialBackoffBuilder::new()
        .with_initial_interval(initial_interval)
        .with_max_interval(max_interval)
        .with_max_elapsed_time(None)
        .build();

    loop {
        let error = match op().await {
            Ok(value) => return Ok(RetryOutcome::Succeeded(value)),
            Err(error) => error,
        };

        let (error, next) = match error {
            backoff::Error::Permanent(error) => {
                tracing::error!(
                    "Failed operation `{}` with permanent error: {:#?}, we will not retry",
                    description,
                    error
                );
                return Err(error);
            }
            backoff::Error::Transient {
                err: error,
                retry_after,
            } => {
                let next = if let Some(retry_after) = retry_after {
                    retry_after
                } else {
                    backoff
                        .next_backoff()
                        .context("An unbounded retry schedule unexpectedly ended")?
                };
                (error, next)
            }
        };

        tracing::warn!(
            "Failed operation `{}` with error: {:#?}, retrying in {} seconds",
            description,
            error,
            next.as_secs()
        );

        if wait.wait(next).await? == RetryDirective::Stop {
            return Ok(RetryOutcome::Stopped);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyhow::anyhow;
    use futures::FutureExt;

    struct ImmediateWait {
        waits: Vec<Duration>,
        directive: RetryDirective,
    }

    impl RetryWait for ImmediateWait {
        fn wait(
            &mut self,
            duration: Duration,
        ) -> LocalBoxFuture<'_, anyhow::Result<RetryDirective>> {
            self.waits.push(duration);
            futures::future::ready(Ok(self.directive)).boxed_local()
        }
    }

    #[test]
    fn countdown_expiry_runs_the_next_attempt() {
        futures::executor::block_on(async {
            let mut attempts = 0;
            let mut wait = ImmediateWait {
                waits: Vec::new(),
                directive: RetryDirective::Retry,
            };

            let outcome = retry_with_wait(
                "test operation",
                || {
                    attempts += 1;
                    let attempt = attempts;
                    async move {
                        if attempt == 1 {
                            return Err(backoff::Error::transient(anyhow!("try again")));
                        }
                        Ok(42)
                    }
                },
                Duration::from_secs(1),
                Duration::from_secs(60),
                &mut wait,
            )
            .await
            .expect("retry should succeed");

            assert_eq!(outcome, RetryOutcome::Succeeded(42));
            assert_eq!(attempts, 2);
            assert_eq!(wait.waits.len(), 1);
            assert!(wait.waits[0] > Duration::ZERO);
        });
    }

    #[test]
    fn interruptible_wait_can_stop_before_another_attempt() {
        futures::executor::block_on(async {
            let mut attempts = 0;
            let mut wait = ImmediateWait {
                waits: Vec::new(),
                directive: RetryDirective::Stop,
            };

            let outcome = retry_with_wait(
                "test operation",
                || {
                    attempts += 1;
                    async { Err::<(), _>(backoff::Error::transient(anyhow!("try again"))) }
                },
                Duration::from_secs(1),
                Duration::from_secs(60),
                &mut wait,
            )
            .await
            .expect("retry should stop cleanly");

            assert_eq!(outcome, RetryOutcome::Stopped);
            assert_eq!(attempts, 1);
            assert_eq!(wait.waits.len(), 1);
        });
    }
}
