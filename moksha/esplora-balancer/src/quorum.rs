use crate::{operations, Attempt, Balancer, Classify, Client, Error, EsploraError};
use bdk_wallet::bitcoin::{Transaction, Txid};
use std::future::Future;
use std::time::Duration;

impl Balancer {
    pub async fn quorum<T, E, F, Fut>(
        &self,
        operation: &'static str,
        deadline: Duration,
        want: usize,
        work: F,
    ) -> Result<Vec<T>, Error>
    where
        F: Fn(Client) -> Fut,
        Fut: Future<Output = Result<T, E>>,
        E: Classify + Into<anyhow::Error>,
    {
        let want = want.clamp(1, self.backends.len());

        let start = || {
            self.backends
                .iter()
                .map(|backend| {
                    let running = self.attempt(backend, operation, deadline, &work);
                    async move { (backend.url.as_str(), running.await) }
                })
                .collect::<futures::stream::FuturesUnordered<_>>()
        };
        let mut expected = self.expected_genesis.get();
        let mut running = start();
        let mut answers = Vec::new();
        let mut attempts = Vec::new();

        while let Some((url, outcome)) = futures::StreamExt::next(&mut running).await {
            if expected != self.expected_genesis.get() {
                expected = self.expected_genesis.get();
                answers.clear();
                attempts.clear();
                running = start();
                continue;
            }

            match outcome {
                Ok(answer) => answers.push(answer),
                Err(error) => attempts.push(Attempt {
                    url: url.to_string(),
                    error: error.into(),
                }),
            }

            if answers.len() >= want {
                crate::error::log_attempts(operation, &attempts, "quorum reached");
                return Ok(answers);
            }
        }

        crate::error::log_attempts(operation, &attempts, "quorum missed");
        Err(Error::Exhausted {
            operation,
            attempts,
        })
    }

    pub async fn agreed_tip_height(&self, want: usize) -> Result<u32, Error> {
        let heights = self
            .quorum(
                "the chain tip",
                self.request_deadline,
                want,
                |client| async move {
                    client
                        .get_height()
                        .await
                        .map_err(|error| EsploraError::from_client(operations::TIP, &error))
                },
            )
            .await?;

        heights.into_iter().min().ok_or(Error::Exhausted {
            operation: "the chain tip",
            attempts: Vec::new(),
        })
    }

    pub async fn raw_transaction_quorum(
        &self,
        txid: Txid,
        want: usize,
    ) -> Result<Option<Transaction>, Error> {
        let answers = self
            .quorum(
                "a raw transaction",
                self.request_deadline,
                want,
                |client| async move {
                    client
                        .get_tx(&txid)
                        .await
                        .map_err(|error| EsploraError::from_client(operations::RAW_TX, &error))
                },
            )
            .await?;

        Ok(answers.into_iter().flatten().next())
    }
}
