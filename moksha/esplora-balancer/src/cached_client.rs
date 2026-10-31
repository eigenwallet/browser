use crate::TimerSleeper;
use bdk_esplora::esplora_client::{AsyncClient, Error};
use futures::lock::Mutex;
use std::collections::HashMap;
use std::ops::Deref;
use std::rc::Rc;
use std::time::Duration;
use web_time::Instant;

#[derive(Clone)]
pub struct CachedEsploraClient {
    inner: AsyncClient<TimerSleeper>,
    fee_cache_lifetime: Duration,
    fee_cache: Rc<Mutex<Option<CachedFees>>>,
}

struct CachedFees {
    estimates: HashMap<u16, f64>,
    fetched_at: Instant,
}

impl CachedEsploraClient {
    pub fn new(inner: AsyncClient<TimerSleeper>, fee_cache_lifetime: Duration) -> Self {
        Self {
            inner,
            fee_cache_lifetime,
            fee_cache: Rc::new(Mutex::new(None)),
        }
    }

    pub async fn get_fee_estimates(&self) -> Result<HashMap<u16, f64>, Error> {
        let mut cache = self.fee_cache.lock().await;
        if let Some(cached) = cache.as_ref() {
            if cached.fetched_at.elapsed() < self.fee_cache_lifetime {
                return Ok(cached.estimates.clone());
            }
        }

        let estimates = self.inner.get_fee_estimates().await?;
        if estimates
            .values()
            .any(|rate| !rate.is_finite() || *rate <= 0.0)
        {
            return Err(Error::InvalidResponse);
        }

        *cache = Some(CachedFees {
            estimates: estimates.clone(),
            fetched_at: Instant::now(),
        });
        Ok(estimates)
    }
}

impl Deref for CachedEsploraClient {
    type Target = AsyncClient<TimerSleeper>;

    fn deref(&self) -> &Self::Target {
        &self.inner
    }
}
