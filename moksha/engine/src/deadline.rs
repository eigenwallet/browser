use futures::future::{select, Either};
use std::future::Future;
use std::time::Duration;

#[derive(Debug, Clone, Copy)]
pub(crate) struct Elapsed {
    pub operation: &'static str,
    pub deadline: Duration,
}

impl std::fmt::Display for Elapsed {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "{} did not finish within {}s",
            self.operation,
            self.deadline.as_secs()
        )
    }
}

impl std::error::Error for Elapsed {}

pub(crate) async fn within<T>(
    operation: &'static str,
    deadline: Duration,
    work: impl Future<Output = T>,
) -> Result<T, Elapsed> {
    futures::pin_mut!(work);

    let Either::Left((output, _)) = select(work, futures_timer::Delay::new(deadline)).await else {
        return Err(Elapsed {
            operation,
            deadline,
        });
    };

    Ok(output)
}
