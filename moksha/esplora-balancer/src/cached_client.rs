use crate::{operations, request, verify_genesis, EsploraError, TimerSleeper};
use bdk_esplora::esplora_client::{AsyncClient, Error};
use bdk_wallet::bitcoin::BlockHash;
use bdk_wallet::chain::CheckPoint;
use futures::lock::Mutex;
use std::collections::HashMap;
use std::ops::Deref;
use std::rc::Rc;
use std::time::Duration;
use web_time::Instant;

#[derive(Clone)]
pub struct CachedEsploraClient {
    inner: AsyncClient<TimerSleeper>,
    genesis: Rc<Mutex<Option<BlockHash>>>,
    fee_cache_lifetime: Duration,
    fee_cache: Rc<Mutex<Option<CachedFees>>>,
}

struct CachedFees {
    genesis: BlockHash,
    estimates: HashMap<u16, f64>,
    fetched_at: Instant,
}

impl CachedEsploraClient {
    pub fn new(inner: AsyncClient<TimerSleeper>, fee_cache_lifetime: Duration) -> Self {
        Self {
            inner,
            genesis: Rc::new(Mutex::new(None)),
            fee_cache_lifetime,
            fee_cache: Rc::new(Mutex::new(None)),
        }
    }

    pub(super) async fn verify_before_request(
        &self,
        expected: Option<BlockHash>,
    ) -> Result<(), EsploraError> {
        let Some(expected) = expected else {
            return Ok(());
        };
        self.check_chain(expected, |served| served == expected)
            .await
    }

    pub(super) async fn verify_after_request(
        &self,
        expected: Option<BlockHash>,
    ) -> Result<(), EsploraError> {
        let Some(expected) = expected else {
            return Ok(());
        };
        self.check_chain(expected, |_| true).await
    }

    async fn check_chain(
        &self,
        expected: BlockHash,
        use_cached: impl FnOnce(BlockHash) -> bool,
    ) -> Result<(), EsploraError> {
        let mut genesis = self.genesis.lock().await;
        if let Some(served) = genesis.filter(|served| use_cached(*served)) {
            return verify_genesis(expected, served);
        }

        let served = request(operations::GENESIS, self.inner.get_block_hash(0)).await?;
        *genesis = Some(served);
        verify_genesis(expected, served)
    }

    pub(crate) async fn check_scan_chain(&self, tip: Option<CheckPoint>) -> anyhow::Result<()> {
        let expected = tip
            .and_then(|tip| tip.get(0))
            .ok_or_else(|| anyhow::anyhow!("Wallet scan lacks a genesis block"))?
            .hash();
        Ok(self.check_chain(expected, |_| false).await?)
    }

    pub async fn get_fee_estimates(
        &self,
        genesis: BlockHash,
    ) -> Result<HashMap<u16, f64>, EsploraError> {
        let mut cache = self.fee_cache.lock().await;
        if let Some(cached) = cache.as_ref() {
            if cached.genesis == genesis && cached.fetched_at.elapsed() < self.fee_cache_lifetime {
                return Ok(cached.estimates.clone());
            }
        }

        self.check_chain(genesis, |_| false).await?;
        let estimates = request(operations::FEES, self.inner.get_fee_estimates()).await?;
        if estimates
            .values()
            .any(|rate| !rate.is_finite() || *rate <= 0.0)
        {
            return Err(EsploraError::from_client(
                operations::FEES,
                &Error::InvalidResponse,
            ));
        }

        *cache = Some(CachedFees {
            genesis,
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
