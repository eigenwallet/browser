use crate::{Classify, EsploraError, Verdict};
use futures::future::{select, Either};
use std::future::Future;
use std::time::Duration;

pub(super) async fn within<T, E: Classify + Into<anyhow::Error>>(
    operation: &'static str,
    deadline: Duration,
    work: impl Future<Output = Result<T, WithinError<E>>>,
) -> Result<T, WithinError<E>> {
    let Some(answer) = race(deadline, work).await else {
        return Err(WithinError::Timeout(EsploraError::Timeout {
            operation,
            deadline,
        }));
    };

    answer
}

pub(super) enum WithinError<E> {
    Genesis(EsploraError),
    Work(E),
    Timeout(EsploraError),
}

impl<E: Classify> Classify for WithinError<E> {
    fn verdict(&self) -> Verdict {
        match self {
            Self::Work(error) => error.verdict(),
            Self::Genesis(error) | Self::Timeout(error) => error.verdict(),
        }
    }

    fn rate_limited(&self) -> bool {
        match self {
            Self::Work(error) => error.rate_limited(),
            Self::Genesis(error) | Self::Timeout(error) => error.rate_limited(),
        }
    }
}

impl<E: Into<anyhow::Error>> From<WithinError<E>> for anyhow::Error {
    fn from(error: WithinError<E>) -> Self {
        match error {
            WithinError::Work(error) => error.into(),
            WithinError::Genesis(error) | WithinError::Timeout(error) => anyhow::Error::new(error),
        }
    }
}

pub(super) async fn race<T>(deadline: Duration, work: impl Future<Output = T>) -> Option<T> {
    futures::pin_mut!(work);

    match select(work, futures_timer::Delay::new(deadline)).await {
        Either::Left((output, _)) => Some(output),
        Either::Right(_) => None,
    }
}
