use crate::{Classify, EsploraError, Verdict};
use futures::future::{select, Either};
use std::future::Future;
use std::time::Duration;

pub(super) async fn within<T, E: Classify + Into<anyhow::Error>>(
    operation: &'static str,
    deadline: Duration,
    work: impl Future<Output = Result<T, E>>,
    url: &str,
) -> Result<T, WithinError<E>> {
    let Some(answer) = race(deadline, work).await else {
        tracing::debug!(%url, %operation, seconds = deadline.as_secs(), "esplora backend did not answer in time");

        return Err(WithinError::Timeout(EsploraError::Timeout {
            operation,
            deadline,
        }));
    };

    answer.map_err(WithinError::Work)
}

pub(super) enum WithinError<E> {
    Work(E),
    Timeout(EsploraError),
}

impl<E: Classify> Classify for WithinError<E> {
    fn verdict(&self) -> Verdict {
        match self {
            Self::Work(error) => error.verdict(),
            Self::Timeout(error) => error.verdict(),
        }
    }
}

impl<E: Into<anyhow::Error>> From<WithinError<E>> for anyhow::Error {
    fn from(error: WithinError<E>) -> Self {
        match error {
            WithinError::Work(error) => error.into(),
            WithinError::Timeout(error) => anyhow::Error::new(error),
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
