use std::future::Future;
use std::time::Duration;

use futures::future::{Either, select};
use futures_timer::Delay;

pub async fn sleep(duration: Duration) {
    Delay::new(duration).await;
}

#[derive(Debug, Clone, Copy, thiserror::Error)]
#[error("timeout elapsed")]
pub struct Elapsed;

pub async fn timeout<F: Future>(duration: Duration, future: F) -> Result<F::Output, Elapsed> {
    let future = std::pin::pin!(future);

    match select(future, Delay::new(duration)).await {
        Either::Left((output, _)) => Ok(output),
        Either::Right(((), _)) => Err(Elapsed),
    }
}
