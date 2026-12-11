use crate::open_wallet::{self, OpenWallet};
use crate::withdrawals::WithdrawalHandle;
use anyhow::{anyhow, Context, Result};
use bitcoin::{Address, Amount, Denomination, Transaction};
use bitcoin_wallet::BitcoinWallet;
use core::future::Future;
use core::time::Duration;
#[cfg(doc)]
use moksha_protocol::Command;
use moksha_protocol::{
    BitcoinWithdrawDetails, BitcoinWithdrawDiscardReason, BitcoinWithdrawRequest,
    BitcoinWithdrawStep, Emitter, EngineEvent,
};
use std::rc::Rc;
use std::sync::Arc;
use uuid::Uuid;

const CONFIRMATION_TIMEOUT: Duration = Duration::from_secs(30 * 60);

const RETRY_DELAYS: [Duration; 2] = [Duration::from_secs(1), Duration::from_secs(2)];

struct Withdrawal<E> {
    flow_id: Uuid,
    open: Rc<OpenWallet>,
    wallet: Arc<dyn BitcoinWallet>,
    address: Address,
    amount: Option<Amount>,
    emitter: E,
}

struct Confirmed {
    transaction: Transaction,
    details: BitcoinWithdrawDetails,
}

pub(crate) async fn start<E>(
    withdrawals: &WithdrawalHandle,
    flow_id: &str,
    address: &str,
    amount_sats: Option<u64>,
    emitter: E,
) -> Result<()>
where
    E: Emitter + Clone + 'static,
{
    let flow_id =
        Uuid::parse_str(flow_id).with_context(|| format!("{flow_id} is not a withdrawal id"))?;
    let open = open_wallet::open()?;
    let address = crate::swap::parse_bitcoin_address(open_wallet::network()?, address)?;
    let wallet = moksha_bitcoin_wallet::handle(
        open_wallet::bitcoin()?,
        open_wallet::apollo_enabled()?,
        &crate::swap::env_config()?,
        emitter.clone(),
    )?;
    let withdrawal = Withdrawal {
        flow_id,
        open,
        wallet,
        address,
        amount: amount_sats.map(Amount::from_sat),
        emitter,
    };

    withdrawals
        .start(flow_id, move || withdrawal.run())
        .await
        .context("Failed to start the withdrawal")
}

impl<E: Emitter> Withdrawal<E> {
    async fn run(self) {
        let confirmed = match self.confirm().await {
            Ok(Ok(confirmed)) => confirmed,
            Ok(Err(reason)) => return self.emit(BitcoinWithdrawStep::Discarded { reason }),
            Err(error) => return self.emit(self.failed(&error, false)),
        };

        let details = confirmed.details.clone();
        let last = match self.publish(confirmed).await {
            Ok(()) => BitcoinWithdrawStep::Published { details },
            Err(error) => self.failed(&error, true),
        };
        self.emit(last);
    }

    async fn confirm(&self) -> Result<Result<Confirmed, BitcoinWithdrawDiscardReason>> {
        self.emit(BitcoinWithdrawStep::Building);

        let (transaction, amount) = retried(
            &RETRY_DELAYS,
            || {
                bitcoin_wallet::build_withdrawal(
                    self.wallet.as_ref(),
                    self.address.clone(),
                    self.amount,
                )
            },
            |error| moksha_bitcoin_wallet::insufficient_funds(error).is_some(),
        )
        .await
        .map_err(|error| self.build_error(error))?;
        let fee = transaction
            .fee()
            .context("Failed to read the fee of the withdrawal transaction")?;
        let txid = transaction.unsigned_tx.compute_txid();
        let details = BitcoinWithdrawDetails {
            txid: txid.to_string(),
            address: self.address.to_string(),
            amount_sats: amount.to_sat(),
            fee_sats: fee.to_sat(),
        };

        if let Err(reason) = crate::channel::pending::await_withdraw_confirmation(
            &self.emitter,
            self.flow_id,
            details.clone(),
            CONFIRMATION_TIMEOUT,
        )
        .await?
        {
            return Ok(Err(reason));
        }

        let spendable = self
            .open
            .if_still_open(|open| open.bitcoin.can_spend_inputs(&transaction))
            .context("Failed to publish the withdrawal of a wallet that is closed")??;
        anyhow::ensure!(
            spendable,
            "Another transaction used the coins of this withdrawal. Create the transaction again."
        );
        let transaction = self
            .wallet
            .sign_and_finalize(transaction)
            .await
            .context("Failed to sign the withdrawal transaction")?;
        anyhow::ensure!(
            transaction.compute_txid() == txid,
            "The signed withdrawal transaction is not the transaction that the user confirmed"
        );

        Ok(Ok(Confirmed {
            transaction,
            details,
        }))
    }

    async fn publish(&self, confirmed: Confirmed) -> Result<()> {
        self.emit(BitcoinWithdrawStep::Publishing {
            details: confirmed.details,
        });

        let txid = retried(
            &RETRY_DELAYS,
            || {
                self.wallet
                    .broadcast_without_subscription(confirmed.transaction.clone(), "withdraw")
            },
            |_| false,
        )
        .await
        .context("Failed to publish the withdrawal transaction")?;
        tracing::info!(target: "moksha_engine", flow_id = %self.flow_id, %txid, "Published the Bitcoin withdrawal");

        Ok(())
    }

    fn build_error(&self, error: anyhow::Error) -> anyhow::Error {
        let (Some(amount), Some(funds)) = (
            self.amount,
            moksha_bitcoin_wallet::insufficient_funds(&error),
        ) else {
            return error.context("Failed to build the withdrawal transaction");
        };

        anyhow!(insufficient_funds_message(
            amount,
            funds.needed,
            funds.available
        ))
    }

    fn failed(&self, error: &anyhow::Error, maybe_published: bool) -> BitcoinWithdrawStep {
        let error = crate::channel::error_chain(error);
        tracing::error!(
            target: "moksha_engine",
            flow_id = %self.flow_id,
            %error,
            maybe_published,
            "Bitcoin withdrawal failed"
        );

        BitcoinWithdrawStep::Failed {
            error,
            maybe_published,
        }
    }

    fn emit(&self, step: BitcoinWithdrawStep) {
        self.emitter
            .emit(EngineEvent::BitcoinWithdraw(BitcoinWithdrawRequest {
                flow_id: self.flow_id.to_string(),
                step,
            }));
    }
}

fn insufficient_funds_message(amount: Amount, needed: Amount, available: Amount) -> String {
    let btc = |amount: Amount| amount.to_string_in(Denomination::Bitcoin);
    let (specified, has) = (btc(amount), btc(available));

    if let Some(fee) = needed.checked_sub(amount).filter(|_| amount <= available) {
        let fee = btc(fee);
        return format!(
            "You specified {specified} BTC and the network fee is {fee} BTC, but the wallet has only {has} BTC."
        );
    }

    format!("You specified {specified} BTC, but the wallet has only {has} BTC.")
}

async fn retried<T, Fut>(
    delays: &[Duration],
    mut step: impl FnMut() -> Fut,
    is_final: impl Fn(&anyhow::Error) -> bool,
) -> Result<T>
where
    Fut: Future<Output = Result<T>>,
{
    for delay in delays {
        let error = match step().await {
            Ok(value) => return Ok(value),
            Err(error) if is_final(&error) => return Err(error),
            Err(error) => error,
        };
        tracing::warn!(target: "moksha_engine", ?delay, "A step of a Bitcoin withdrawal failed and runs again: {error:#}");
        swap_p2p::timer::sleep(*delay).await;
    }

    step().await
}

#[cfg(test)]
mod tests;
