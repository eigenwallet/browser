use crate::{operations, Balancer, Error, EsploraError};
use bdk_wallet::bitcoin::Transaction;

impl Balancer {
    pub async fn broadcast(&self, transaction: &Transaction) -> Result<(), Error> {
        self.call(operations::BROADCAST.name, self.request_deadline, |client| {
            let transaction = transaction.clone();

            async move {
                let Err(error) = client.broadcast(&transaction).await else {
                    return Ok(());
                };

                let error = EsploraError::from_client(operations::BROADCAST, &error);

                match already_known(&error) {
                    true => Ok(()),
                    false => Err(error),
                }
            }
        })
        .await
    }
}

fn already_known(error: &EsploraError) -> bool {
    let EsploraError::Http {
        status, message, ..
    } = error
    else {
        return false;
    };

    if !(400..500).contains(status) {
        return false;
    }

    let message = message.to_ascii_lowercase();

    message.contains("txn-already-known")
        || message.contains("txn-already-in-mempool")
        || message.contains("transaction outputs already in utxo set")
        || message.contains("transaction already in block chain")
}

#[cfg(test)]
mod tests;
