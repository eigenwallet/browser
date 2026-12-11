mod common;

use crate::SwapEventLoopHandle;
use crate::apollo::{self, Apollo, ApolloEncryptionKey, ApolloManager};
use crate::monero_wallet::{ConfirmationListener, MoneroWallet};
use crate::progress::{LockBitcoinDetails, SwapProgressEmitter, TauriSwapProgressEvent};
use crate::retry::retry;
use anyhow::{Context as AnyContext, Result};
use bitcoin_wallet::{BitcoinWallet, Watchable};
use common::{
    InfallibleVerifyXmrLockTransaction, InfallibleXmrRedeemable, RecvTransferProof,
    WaitForBtcRedeem, WaitForIncomingXmrLockTransaction, XmrLockTransactionValidity, XmrRedeemable,
    infallible_wait_for_monero_tx_confirmation, keep_bitcoin_tx_published,
};
use std::sync::Arc;
use std::time::Duration;
use swap_core::bitcoin;
use swap_core::bitcoin::ExpiredTimelocks;
use swap_core::monero;
use swap_core::monero::BlockHeight;
use swap_core::monero::MoneroAddressPool;
use swap_env::env;
use swap_machine::bob::{
    BobState, HermesProgress, RefundType, State4, State5, State6, SwapSecretKeys, is_swap_complete,
};
use swap_machine::common::Database;
use swap_p2p::protocols::cooperative_xmr_redeem_after_punish::Response::{Fullfilled, Rejected};
use swap_p2p::protocols::swap_setup::bob::NewSwap;
use tokio::select;
use uuid::Uuid;

const PRE_BTC_LOCK_APPROVAL_TIMEOUT_SECS: u64 = 90;

const PRE_BTC_LOCK_PREPARATION_TIMEOUT: Duration = Duration::from_secs(60);

const _: () = assert!(
    PRE_BTC_LOCK_PREPARATION_TIMEOUT.as_secs() + PRE_BTC_LOCK_APPROVAL_TIMEOUT_SECS + 30
        <= swap_p2p::defaults::SWAP_SETUP_DECISION_TIMEOUT.as_secs()
);

fn now_unix_secs() -> Result<i64> {
    let elapsed = web_time::SystemTime::now()
        .duration_since(web_time::UNIX_EPOCH)
        .context("The wall clock is before the Unix epoch")?;
    i64::try_from(elapsed.as_secs()).context("The wall clock does not fit into i64 Unix seconds")
}

async fn check_for_tx_redeem_and_xmr_lock(
    state: &State6,
    bitcoin_wallet: &dyn BitcoinWallet,
    monero_wallet: &dyn MoneroWallet,
) -> Result<Option<State5>> {
    let Some(s_a) = state.check_for_tx_redeem(bitcoin_wallet).await? else {
        return Ok(None);
    };

    tracing::info!("Alice redeemed the Bitcoin, scanning for the Monero lock transaction");

    let (public_spend_key, private_view_key) = state.xmr_view_keys(&s_a);
    let lock_tx_hash = monero_wallet
        .wait_for_incoming_transfer(
            public_spend_key,
            private_view_key,
            state.xmr,
            state.monero_wallet_restore_blockheight,
        )
        .await
        .context("Failed to find the Monero lock transaction after Alice redeemed the Bitcoin")?;

    Ok(Some(state.redeemed(
        s_a,
        monero::TransferProofMaybeWithTxKey::new_without_tx_key(lock_tx_hash),
    )))
}

async fn wait_for_tx_redeem_and_xmr_lock(
    state: &State6,
    bitcoin_wallet: &dyn BitcoinWallet,
    monero_wallet: &dyn MoneroWallet,
) -> State5 {
    loop {
        match check_for_tx_redeem_and_xmr_lock(state, bitcoin_wallet, monero_wallet).await {
            Ok(Some(state5)) => return state5,
            Ok(None) => {}
            Err(error) => {
                tracing::warn!(%error, "Failed to check for tx_redeem, will retry");
            }
        }

        swap_p2p::timer::sleep(Duration::from_secs(BTC_REDEEM_FORCE_LOOKUP_INTERVAL_SECS)).await;
    }
}

const XMR_REDEEM_REPUBLISH_INTERVAL: Duration = Duration::from_secs(60);

const BTC_REFUND_REPUBLISH_INTERVAL: Duration = Duration::from_secs(60);

const BTC_REDEEM_FORCE_LOOKUP_INTERVAL_SECS: u64 = 120;

pub struct Swap {
    pub state: BobState,
    pub event_loop_handle: SwapEventLoopHandle,
    pub db: Arc<dyn Database + Send + Sync>,
    pub bitcoin_wallet: Arc<dyn BitcoinWallet>,
    pub monero_wallet: Arc<dyn MoneroWallet>,
    pub env_config: env::Config,
    pub id: Uuid,
    pub monero_receive_pool: MoneroAddressPool,
    pub secret_keys: SwapSecretKeys,
    pub apollo_encryption_key: ApolloEncryptionKey,
    pub event_emitter: Option<Arc<dyn SwapProgressEmitter>>,
    pub apollo: Option<Arc<dyn ApolloManager>>,
}

#[allow(clippy::too_many_arguments)]
pub async fn run(swap: Swap) -> Result<BobState> {
    run_until(swap, is_swap_complete).await
}

pub async fn run_until(mut swap: Swap, is_target_state: fn(&BobState) -> bool) -> Result<BobState> {
    run_swap_until(&mut swap, is_target_state).await
}

pub async fn run_swap_until(
    swap: &mut Swap,
    mut is_target_state: impl FnMut(&BobState) -> bool,
) -> Result<BobState> {
    let mut current_state = swap.state.clone();

    while !is_target_state(&current_state) && !is_swap_complete(&current_state) {
        let next_state = advance_state(
            swap.id,
            current_state.clone(),
            &mut swap.event_loop_handle,
            swap.db.clone(),
            swap.bitcoin_wallet.clone(),
            swap.monero_wallet.clone(),
            swap.monero_receive_pool.clone(),
            &swap.apollo_encryption_key,
            &swap.secret_keys,
            swap.apollo.as_deref(),
            swap.event_emitter.clone(),
            swap.env_config,
        )
        .await?;

        retry(
            "Persisting latest Bob state",
            || {
                let db = swap.db.clone();
                let swap_id = swap.id;
                let state = next_state.clone();

                async move {
                    db.insert_latest_state(swap_id, state.into())
                        .await
                        .map_err(backoff::Error::transient)
                }
            },
            None,
            None,
        )
        .await
        .expect("we never stop retrying to persist the latest Bob state");

        if crate::state::is_run_at_most_once(&current_state) && next_state == current_state {
            break;
        }

        current_state = next_state;
    }

    swap.state = current_state.clone();

    Ok(current_state)
}

#[allow(clippy::too_many_arguments)]
async fn advance_state(
    swap_id: Uuid,
    state: BobState,
    event_loop_handle: &mut SwapEventLoopHandle,
    db: Arc<dyn Database + Send + Sync>,
    bitcoin_wallet: Arc<dyn BitcoinWallet>,
    monero_wallet: Arc<dyn MoneroWallet>,
    monero_receive_pool: MoneroAddressPool,
    apollo_encryption_key: &ApolloEncryptionKey,
    secret_keys: &SwapSecretKeys,
    apollo: Option<&dyn ApolloManager>,
    event_emitter: Option<Arc<dyn SwapProgressEmitter>>,
    env_config: env::Config,
) -> Result<BobState> {
    if let Some(substate) = state.substate() {
        tracing::debug!(%state, %substate, "Advancing state");
    } else {
        tracing::debug!(%state, "Advancing state");
    }

    Ok(match state {
        BobState::Started {
            btc_amount,
            change_address,
            refund_address,
            tx_lock_fee,
            tx_apollo_fee,
        } => {
            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::CheckingMoneroNodeConnectivity,
            );
            retry(
                "Monero daemon RPC health check",
                || async {
                    monero_wallet
                        .rpc_health_check()
                        .await
                        .map_err(backoff::Error::transient)
                },
                Duration::from_secs(45),
                None,
            )
            .await
            .context("Monero daemon RPC health check failed; cannot start swap")?;

            let rate = bitcoin::SwapFeeRate::from_estimate(bitcoin_wallet.swap_fee_rate().await?)?;
            let fee_limits = swap_machine::common::swap_fee_limits(rate, btc_amount)?;
            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::SwapSetupInflight {
                    btc_lock_amount: btc_amount,
                },
            );

            let state2 = event_loop_handle
                .setup_swap(NewSwap {
                    swap_id,
                    secret_keys: secret_keys.clone(),
                    btc: btc_amount,
                    tx_lock_fee,
                    fee_limits,
                    tx_apollo_fee,
                    bitcoin_refund_address: refund_address
                        .unwrap_or_else(|| change_address.clone()),
                    bitcoin_change_address: change_address,
                })
                .await?;

            tracing::info!(%swap_id, "Starting new swap");

            BobState::SwapSetupCompleted(state2)
        }
        BobState::SwapSetupCompleted(state2) => {
            if !event_loop_handle.has_pending_swap_setup() {
                tracing::warn!("The swap setup with Alice is no longer open. Aborting the swap.");
                return Ok(BobState::SafelyAborted);
            }

            let xmr_receive_amount = state2.xmr;
            let btc_amnesty_amount = state2
                .btc_amnesty_amount
                .context("btc_amnesty_amount missing")?;

            let (state3, tx_lock) = state2.lock_btc().await?;
            let signed_tx = bitcoin_wallet
                .sign_and_finalize(tx_lock.clone().into())
                .await
                .context("Failed to sign Bitcoin lock transaction")?;

            let btc_network_fee = tx_lock.fee().context("Failed to get fee")?;
            let btc_lock_amount = signed_tx
                .output
                .first()
                .context("Failed to get lock amount")?
                .value;

            let apollo_enabled = state3.tx_lock.has_apollo_output();
            let details = LockBitcoinDetails {
                btc_lock_amount,
                btc_network_fee,
                btc_amnesty_amount,
                xmr_receive_amount,
                monero_receive_pool: monero_receive_pool.clone(),
                swap_id,
                has_full_refund_signature: state3.refund_signatures.has_full_refund_encsig(),
                btc_apollo_fee: apollo_enabled
                    .then(|| state3.tx_lock.tx_apollo_fee())
                    .transpose()?,
                cancel_timelock: state3.cancel_timelock,
                punish_timelock: state3.punish_timelock,
            };

            let prepared = swap_p2p::timer::timeout(PRE_BTC_LOCK_PREPARATION_TIMEOUT, async {
                let monero_wallet_restore_blockheight = retry(
                    "Fetch current Monero blockheight",
                    || async {
                        monero_wallet
                            .block_height()
                            .await
                            .map_err(backoff::Error::transient)
                    },
                    PRE_BTC_LOCK_PREPARATION_TIMEOUT,
                    None,
                )
                .await
                .context("Failed to fetch current Monero blockheight")?;

                tracing::debug!(
                    %monero_wallet_restore_blockheight,
                    "Recording monero wallet restore blockheight",
                );

                let monero_wallet_restore_blockheight = BlockHeight {
                    height: monero_wallet_restore_blockheight,
                };
                if !apollo_enabled {
                    return Ok((monero_wallet_restore_blockheight, None));
                }
                let payload = Apollo::new(
                    swap_id,
                    db.get_peer_id(swap_id).await?,
                    monero_wallet_restore_blockheight,
                    monero_receive_pool,
                    &state3,
                    secret_keys,
                )?
                .encrypt(apollo_encryption_key)
                .context("Failed to prepare Apollo before locking Bitcoin")?;

                let apollo_vout = state3.tx_lock.apollo_output_vout()?;
                let apollo_tx = apollo::build_tx_apollo(
                    bitcoin_wallet.as_ref(),
                    &signed_tx,
                    apollo_vout,
                    payload,
                )
                .await
                .context("Failed to construct Apollo before locking Bitcoin")?;

                Ok::<_, anyhow::Error>((monero_wallet_restore_blockheight, Some(apollo_tx)))
            })
            .await
            .context("Timed out preparing the swap before the approval")
            .and_then(|prepared| prepared);
            let (monero_wallet_restore_blockheight, apollo_tx) = match prepared {
                Ok(prepared) => prepared,
                Err(error) => {
                    if let Err(abort_error) = event_loop_handle.abort_swap_setup().await {
                        tracing::warn!(
                            ?abort_error,
                            "Failed to tell Alice that we cannot continue the swap"
                        );
                    }
                    return Err(error);
                }
            };

            let approval_result = event_emitter
                .request_bitcoin_approval(details, PRE_BTC_LOCK_APPROVAL_TIMEOUT_SECS)
                .await;

            match approval_result {
                Ok(true) => {
                    event_emitter.emit_swap_progress_event(
                        swap_id,
                        TauriSwapProgressEvent::RetrievingMoneroBlockheight,
                    );

                    if let Err(error) = event_loop_handle.commit_swap_setup().await {
                        tracing::warn!(
                            ?error,
                            "Alice did not confirm the swap. We will not lock the Bitcoin."
                        );
                        return Ok(BobState::SafelyAborted);
                    }

                    let publish_deadline = now_unix_secs()?
                        + i64::try_from((env_config.bitcoin_lock_mempool_timeout / 2).as_secs())
                            .context(
                                "The Bitcoin lock mempool timeout does not fit into i64 seconds",
                            )?;

                    BobState::BtcLockReadyToPublish {
                        btc_lock_tx_signed: signed_tx,
                        apollo_tx,
                        state3,
                        monero_wallet_restore_blockheight,
                        publish_deadline: Some(publish_deadline),
                        broadcast_attempted: false,
                    }
                }
                Ok(false) => {
                    tracing::warn!("User denied or timed out on swap offer approval");
                    if let Err(error) = event_loop_handle.abort_swap_setup().await {
                        tracing::warn!(?error, "Failed to tell Alice that we declined the swap");
                    }

                    BobState::SafelyAborted
                }
                Err(err) => {
                    tracing::warn!(%err, "Failed to get user approval for swap offer. Assuming swap was aborted.");
                    if let Err(error) = event_loop_handle.abort_swap_setup().await {
                        tracing::warn!(?error, "Failed to tell Alice that we declined the swap");
                    }

                    BobState::SafelyAborted
                }
            }
        }
        BobState::BtcLockReadyToPublish {
            btc_lock_tx_signed,
            apollo_tx,
            state3,
            monero_wallet_restore_blockheight,
            publish_deadline,
            broadcast_attempted: false,
        } => {
            let now = now_unix_secs()?;
            if publish_deadline.is_some_and(|deadline| now > deadline) {
                tracing::warn!(
                    "Too late to publish the Bitcoin lock transaction, Alice no longer waits for it. It was never broadcast, so we abort the swap."
                );
                return Ok(BobState::SafelyAborted);
            }

            let wallet_spends =
                wallet_spends_of_lock_inputs(bitcoin_wallet.as_ref(), &state3.tx_lock).await?;
            if !wallet_spends.is_empty() {
                tracing::warn!(
                    "A transaction of our wallet spends an input of the Bitcoin lock transaction. It was never broadcast, so we abort the swap."
                );
                return Ok(BobState::SafelyAborted);
            }

            BobState::BtcLockReadyToPublish {
                btc_lock_tx_signed,
                apollo_tx,
                state3,
                monero_wallet_restore_blockheight,
                publish_deadline,
                broadcast_attempted: true,
            }
        }
        BobState::BtcLockReadyToPublish {
            btc_lock_tx_signed,
            apollo_tx,
            state3,
            monero_wallet_restore_blockheight,
            broadcast_attempted: true,
            ..
        } => {
            event_emitter
                .emit_swap_progress_event(swap_id, TauriSwapProgressEvent::BtcLockPublishInflight);

            if let Some(apollo_tx) = &apollo_tx {
                apollo::persist_constructed_apollo(db.as_ref(), swap_id, apollo_tx).await?;
                bitcoin_wallet.reserve_outpoints(vec![apollo_tx.input[0].previous_output]);
            }

            let published = publish_lock(
                bitcoin_wallet.as_ref(),
                &btc_lock_tx_signed,
                &state3.tx_lock,
                env_config.bitcoin_finality_confirmations,
            )
            .await?;

            if !published {
                tracing::warn!(
                    %swap_id,
                    "A transaction of our wallet spent an input of the Bitcoin lock transaction. The lock transaction can never confirm, so we abort the swap."
                );
                if let Some(apollo_tx) = &apollo_tx {
                    apollo::abandon_apollo(
                        bitcoin_wallet.as_ref(),
                        db.as_ref(),
                        swap_id,
                        apollo_tx,
                    )
                    .await?;
                }

                return Ok(BobState::SafelyAborted);
            }

            if let Some(apollo) = apollo {
                apollo.wake();
            }

            BobState::BtcLocked {
                state3,
                monero_wallet_restore_blockheight,
            }
        }
        BobState::BtcLocked {
            state3,
            monero_wallet_restore_blockheight,
        } => {
            tracing::info!("Waiting for Alice to lock Monero");

            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::BtcLockTxInMempool {
                    btc_lock_txid: state3.tx_lock_id(),
                    btc_lock_confirmations: None,
                },
            );

            let (tx_early_refund_status, tx_lock_status): (
                bitcoin_wallet::Subscription,
                bitcoin_wallet::Subscription,
            ) = tokio::join!(
                bitcoin_wallet.subscribe_to(Box::new(state3.construct_tx_early_refund())),
                bitcoin_wallet.subscribe_to(Box::new(state3.tx_lock.clone()))
            );

            if let Some(transfer_proof) = db
                .get_buffered_transfer_proof(swap_id)
                .await
                .context("Failed to get buffered transfer proof")?
            {
                tracing::debug!(txid = %transfer_proof.tx_hash(), "Found buffered transfer proof");

                return Ok(BobState::XmrLockTransactionCandidate {
                    state: state3,
                    lock_transfer_proof: transfer_proof.into(),
                    monero_wallet_restore_blockheight,
                });
            }

            let cancel_timelock_expires = tx_lock_status.wait_until(|status| {
                match status {
                    bitcoin_wallet::primitives::ScriptStatus::Confirmed(confirmed) => {
                        event_emitter.emit_swap_progress_event(
                            swap_id,
                            TauriSwapProgressEvent::BtcLockTxInMempool {
                                btc_lock_txid: state3.tx_lock_id(),
                                btc_lock_confirmations: Some(u64::from(confirmed.confirmations())),
                            },
                        );
                    }
                    bitcoin_wallet::primitives::ScriptStatus::InMempool => {
                        event_emitter.emit_swap_progress_event(
                            swap_id,
                            TauriSwapProgressEvent::BtcLockTxInMempool {
                                btc_lock_txid: state3.tx_lock_id(),
                                btc_lock_confirmations: Some(0),
                            },
                        );
                    }
                    bitcoin_wallet::primitives::ScriptStatus::Unseen
                    | bitcoin_wallet::primitives::ScriptStatus::Retrying => {
                        event_emitter.emit_swap_progress_event(
                            swap_id,
                            TauriSwapProgressEvent::BtcLockTxInMempool {
                                btc_lock_txid: state3.tx_lock_id(),
                                btc_lock_confirmations: None,
                            },
                        );
                    }
                }

                status.is_confirmed_with(state3.cancel_timelock)
            });

            let wait_for_incoming_xmr_lock_transaction = state3
                .wait_for_incoming_xmr_lock_transaction(
                    &*monero_wallet,
                    swap_id,
                    monero_wallet_restore_blockheight,
                );

            let state6 = state3.cancel(monero_wallet_restore_blockheight);
            let wait_for_tx_redeem =
                wait_for_tx_redeem_and_xmr_lock(&state6, &*bitcoin_wallet, &*monero_wallet);

            select! {
                state5 = wait_for_tx_redeem => {
                    BobState::BtcRedeemed(state5)
                },
                _ = tx_early_refund_status.wait_until_seen() => {
                    BobState::BtcEarlyRefundPublished(state3.cancel(monero_wallet_restore_blockheight))
                },
                transfer_proof = state3.infallible_recv_transfer_proof(event_loop_handle) => {
                    tracing::info!(transfer_proof = ?transfer_proof, "Received Monero transfer proof from Alice");

                    BobState::XmrLockTransactionCandidate {
                        state: state3,
                        lock_transfer_proof: transfer_proof.into(),
                        monero_wallet_restore_blockheight
                    }
                },
                incoming_xmr_lock_transaction = wait_for_incoming_xmr_lock_transaction => {
                    tracing::info!(txid = %incoming_xmr_lock_transaction, "Identified Monero lock transaction candidate during block scanning");

                    let lock_transfer_proof = monero::TransferProofMaybeWithTxKey::new_without_tx_key(incoming_xmr_lock_transaction);

                    BobState::XmrLockTransactionCandidate {
                        state: state3,
                        lock_transfer_proof,
                        monero_wallet_restore_blockheight
                    }
                },
                result = cancel_timelock_expires => {
                    result?;
                    tracing::info!("Alice took too long to lock Monero, cancelling the swap");

                    let state4 = state3.cancel(monero_wallet_restore_blockheight);
                    BobState::CancelTimelockExpired(state4)
                },
            }
        }
        BobState::XmrLockTransactionCandidate {
            state,
            lock_transfer_proof,
            monero_wallet_restore_blockheight,
        } => {
            tracing::debug!(transfer_proof = %lock_transfer_proof.tx_hash(), "Validating Monero lock transaction candidate");

            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::VerifyingXmrLockTx {
                    xmr_lock_txid: lock_transfer_proof.tx_hash(),
                },
            );

            let (tx_early_refund_status, tx_lock_status): (
                bitcoin_wallet::Subscription,
                bitcoin_wallet::Subscription,
            ) = tokio::join!(
                bitcoin_wallet.subscribe_to(Box::new(state.construct_tx_early_refund())),
                bitcoin_wallet.subscribe_to(Box::new(state.tx_lock.clone()))
            );

            let xmr_lock_transaction_verification =
                state.clone().infallible_verify_xmr_lock_transaction(
                    monero_wallet.clone(),
                    lock_transfer_proof.tx_hash(),
                );

            select! {
                validity = xmr_lock_transaction_verification => {
                    if let XmrLockTransactionValidity::Valid { hermes_amount } = validity {
                        tracing::info!(txid = %lock_transfer_proof.tx_hash(), "Monero lock transaction is valid");

                        return Ok(BobState::XmrLockTransactionSeen {
                            state,
                            lock_transfer_proof,
                            monero_wallet_restore_blockheight,
                            hermes_amount,
                        });
                    } else {
                        tracing::warn!(txid = %lock_transfer_proof.tx_hash(), "Monero lock transaction is invalid. It does not transfer the correct amount of Monero to the correct address.");

                        return Ok(BobState::WaitingForCancelTimelockExpiration {
                            state: state.clone(),
                            monero_wallet_restore_blockheight,
                        });
                    }
                }
                result = tx_lock_status.wait_until_confirmed_with(state.cancel_timelock) => {
                    result?;
                    BobState::CancelTimelockExpired(state.cancel(monero_wallet_restore_blockheight))
                },
                _ = tx_early_refund_status.wait_until_seen() => {
                    BobState::BtcEarlyRefundPublished(state.cancel(monero_wallet_restore_blockheight))
                },
            }
        }
        BobState::XmrLockTransactionSeen {
            state,
            lock_transfer_proof,
            monero_wallet_restore_blockheight,
            hermes_amount,
        } => {
            tracing::info!(txid = %lock_transfer_proof.tx_hash(), "Waiting for Monero lock transaction to be fully confirmed");

            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::XmrLockTxInMempool {
                    xmr_lock_txid: lock_transfer_proof.tx_hash(),
                    xmr_lock_tx_confirmations: None,
                    xmr_lock_tx_target_confirmations: env_config
                        .monero_double_spend_safe_confirmations,
                },
            );

            let (tx_lock_status, tx_early_refund_status): (
                bitcoin_wallet::Subscription,
                bitcoin_wallet::Subscription,
            ) = tokio::join!(
                bitcoin_wallet.subscribe_to(Box::new(state.tx_lock.clone())),
                bitcoin_wallet.subscribe_to(Box::new(state.construct_tx_early_refund()))
            );

            let event_emitter_for_callback = event_emitter.clone();

            let wait_for_confirmation = common::infallible_wait_for_xmr_lock_confirmation(
                &*monero_wallet,
                lock_transfer_proof.tx_hash(),
                env_config.monero_double_spend_safe_confirmations,
                Some(Arc::new(
                    move |(
                        xmr_lock_txid,
                        xmr_lock_tx_confirmations,
                        xmr_lock_tx_target_confirmations,
                    )| {
                        event_emitter_for_callback.emit_swap_progress_event(
                            swap_id,
                            TauriSwapProgressEvent::XmrLockTxInMempool {
                                xmr_lock_txid,
                                xmr_lock_tx_confirmations: Some(xmr_lock_tx_confirmations),
                                xmr_lock_tx_target_confirmations,
                            },
                        );
                    },
                ) as ConfirmationListener),
            );

            select! {
                _ = wait_for_confirmation => {
                    BobState::XmrLocked(
                        state.xmr_locked(monero_wallet_restore_blockheight, lock_transfer_proof.clone(), hermes_amount)
                    )
                }
                result = tx_lock_status.wait_until_confirmed_with(state.cancel_timelock) => {
                    result?;
                    BobState::CancelTimelockExpired(state.cancel(monero_wallet_restore_blockheight))
                },
                _ = tx_early_refund_status.wait_until_seen() => {
                    BobState::BtcEarlyRefundPublished(state.cancel(monero_wallet_restore_blockheight))
                },
            }
        }
        BobState::XmrLocked(state) => {
            tracing::info!(
                "Monero lock transaction is fully confirmed. Sending encrypted signature to Alice to allow her to redeem the Bitcoin."
            );

            BobState::EncSigReadyToBeSent {
                state,
                hermes: HermesProgress::None,
                p2p_sent: false,
            }
        }
        BobState::EncSigReadyToBeSent {
            state,
            hermes,
            p2p_sent,
        } => {
            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::InflightEncSig {
                    p2p_sent,
                    hermes: (&hermes).into(),
                },
            );

            if let (HermesProgress::Confirmed(hermes_tx), true) = (&hermes, p2p_sent) {
                return Ok(BobState::EncSigSent {
                    state,
                    hermes_tx: Some(hermes_tx.clone()),
                });
            }

            if p2p_sent && !state.hermes_funding_sufficient() {
                return Ok(BobState::EncSigSent {
                    state,
                    hermes_tx: None,
                });
            }

            let (tx_lock_status, tx_early_refund_status): (
                bitcoin_wallet::Subscription,
                bitcoin_wallet::Subscription,
            ) = tokio::join!(
                bitcoin_wallet.subscribe_to(Box::new(state.tx_lock.clone())),
                bitcoin_wallet.subscribe_to(Box::new(state.construct_tx_early_refund()))
            );

            select! {
                next_hermes = advance_hermes(&*monero_wallet, swap_id, &state, &env_config, &hermes), if state.hermes_funding_sufficient() => {
                    BobState::EncSigReadyToBeSent {
                        state: state.clone(),
                        hermes: next_hermes,
                        p2p_sent,
                    }
                },
                _ = event_loop_handle.send_encrypted_signature(state.tx_redeem_encsig()), if !p2p_sent => {
                    tracing::info!("Sent encrypted signature over p2p");

                    BobState::EncSigReadyToBeSent {
                        state: state.clone(),
                        hermes: hermes.clone(),
                        p2p_sent: true,
                    }
                },
                state5 = state.infallible_wait_for_btc_redeem(&*bitcoin_wallet, BTC_REDEEM_FORCE_LOOKUP_INTERVAL_SECS) => {
                    BobState::BtcRedeemed(state5)
                },
                result = tx_lock_status.wait_until_confirmed_with(state.cancel_timelock) => {
                    result?;

                    let bitcoin_wallet_for_retry = bitcoin_wallet.clone();
                    let redeem_state = retry(
                        "Checking for Bitcoin redeem transaction before canceling after encrypted signature started",
                        || {
                            let bitcoin_wallet = bitcoin_wallet_for_retry.clone();
                            let state_for_attempt = state.clone();

                            async move {
                                let redeem_state = state_for_attempt
                                    .check_for_tx_redeem(&*bitcoin_wallet)
                                    .await
                                    .context("Failed to check for existence of tx_redeem before canceling after encrypted signature started")
                                    .map_err(backoff::Error::transient)?;

                                Ok::<_, backoff::Error<anyhow::Error>>(redeem_state)
                            }
                        },
                        None,
                        None,
                    )
                    .await?;

                    if let Some(state5) = redeem_state {
                        BobState::BtcRedeemed(state5)
                    } else {
                        BobState::CancelTimelockExpired(state.clone().cancel())
                    }
                }
                _ = tx_early_refund_status.wait_until_seen() => {
                    BobState::BtcEarlyRefundPublished(state.clone().cancel())
                },
            }
        }
        BobState::EncSigSent { state, hermes_tx } => {
            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::EncryptedSignatureSent {
                    hermes_used: hermes_tx.is_some(),
                },
            );

            let bitcoin_wallet_for_retry = bitcoin_wallet.clone();

            let redeem_state = retry(
                "Checking for Bitcoin redeem transaction after sending encrypted signature",
                || {
                    let bitcoin_wallet = bitcoin_wallet_for_retry.clone();
                    let state_for_attempt = state.clone();

                    async move {
                        let redeem_state = state_for_attempt
                            .check_for_tx_redeem(&*bitcoin_wallet)
                            .await
                            .context("Failed to check for existence of tx_redeem after sending encrypted signature")
                            .map_err(backoff::Error::transient)?;

                        Ok::<_, backoff::Error<anyhow::Error>>(redeem_state)
                    }
                },
                None,
                None,
            )
            .await?;

            if let Some(state5) = redeem_state {
                return Ok(BobState::BtcRedeemed(state5));
            }

            let (tx_lock_status, tx_early_refund_status): (
                bitcoin_wallet::Subscription,
                bitcoin_wallet::Subscription,
            ) = tokio::join!(
                bitcoin_wallet.subscribe_to(Box::new(state.tx_lock.clone())),
                bitcoin_wallet.subscribe_to(Box::new(state.construct_tx_early_refund()))
            );

            select! {
                state5 = state.infallible_wait_for_btc_redeem(&*bitcoin_wallet, BTC_REDEEM_FORCE_LOOKUP_INTERVAL_SECS) => {
                    BobState::BtcRedeemed(state5)
                },
                result = tx_lock_status.wait_until_confirmed_with(state.cancel_timelock) => {
                    result?;
                    BobState::CancelTimelockExpired(state.cancel())
                }
                _ = tx_early_refund_status.wait_until_seen() => {
                    BobState::BtcEarlyRefundPublished(state.cancel())
                },
            }
        }
        BobState::BtcRedeemed(state) => {
            let event_emitter_for_callback = event_emitter.clone();

            common::infallible_wait_for_xmr_lock_confirmation(
                &*monero_wallet,
                state.lock_transfer_proof.tx_hash(),
                env_config.monero_finality_confirmations,
                Some(Arc::new(
                    move |(
                        xmr_lock_txid,
                        xmr_lock_tx_confirmations,
                        xmr_lock_tx_target_confirmations,
                    )| {
                        event_emitter_for_callback.emit_swap_progress_event(
                            swap_id,
                            TauriSwapProgressEvent::WaitingForXmrConfirmationsBeforeRedeem {
                                xmr_lock_txid,
                                xmr_lock_tx_confirmations,
                                xmr_lock_tx_target_confirmations,
                            },
                        );
                    },
                ) as ConfirmationListener),
            )
            .await
            .context("Failed to wait for Monero lock transaction to be confirmed")?;

            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::ConstructingMoneroRedeem,
            );

            let xmr_redeem_tx = state
                .infallible_construct_xmr_redeem_transaction(
                    &*monero_wallet,
                    swap_id,
                    monero_receive_pool.clone(),
                )
                .await;

            BobState::XmrRedeemConstructed {
                state,
                xmr_redeem_tx,
            }
        }
        BobState::XmrRedeemConstructed {
            state,
            xmr_redeem_tx,
        } => {
            let xmr_redeem_tx_hash = monero::TxHash::from_tx(&xmr_redeem_tx);

            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::PublishingMoneroRedeem {
                    xmr_redeem_tx_hex: hex::encode(xmr_redeem_tx.serialize()),
                },
            );

            let already_swept = retry(
                "Publishing Monero redeem transaction",
                || async {
                    let is_present = monero_wallet
                        .is_transaction_present(&xmr_redeem_tx_hash)
                        .await
                        .context("Failed to check whether Monero redeem transaction is already present on chain")
                        .map_err(backoff::Error::transient)?;

                    if is_present {
                        tracing::info!(%swap_id, %xmr_redeem_tx_hash, "Monero redeem transaction is already present on chain, skipping publish");
                        return Ok(false);
                    }

                    let Err(publish_error) = monero_wallet.publish_transaction(&xmr_redeem_tx).await
                    else {
                        return Ok(false);
                    };

                    if monero_wallet
                        .has_confirmed_double_spent(
                            &xmr_redeem_tx,
                            state.monero_wallet_restore_blockheight,
                            env_config.monero_finality_confirmations,
                        )
                        .await
                        .context("Failed to check whether the Monero lock output was already swept")
                        .map_err(backoff::Error::transient)?
                    {
                        return Ok(true);
                    }

                    Err(backoff::Error::transient(
                        publish_error.context("Failed to publish Monero redeem transaction"),
                    ))
                },
                None,
                None,
            )
            .await
            .context("Failed to publish Monero redeem transaction")?;

            if already_swept {
                tracing::warn!(%swap_id, "Monero lock output was already swept by a confirmed transaction, treating swap as redeemed");

                event_emitter.emit_swap_progress_event(
                    swap_id,
                    TauriSwapProgressEvent::XmrRedeemed {
                        xmr_redeem_txids: vec![],
                        xmr_receive_pool: monero_receive_pool.clone(),
                    },
                );

                return Ok(BobState::XmrRedeemed {
                    tx_lock_id: state.tx_lock_id(),
                });
            }

            tracing::info!(%swap_id, %xmr_redeem_tx_hash, "Published Monero redeem transaction");

            BobState::XmrRedeemPublished {
                state,
                xmr_redeem_tx,
            }
        }
        BobState::XmrRedeemPublished {
            state,
            xmr_redeem_tx,
        } => {
            let xmr_redeem_tx_hash = monero::TxHash::from_tx(&xmr_redeem_tx);

            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::XmrRedeemPublished {
                    xmr_redeem_txids: vec![xmr_redeem_tx_hash.clone()],
                    xmr_receive_pool: monero_receive_pool.clone(),
                    xmr_redeem_tx_hex: hex::encode(xmr_redeem_tx.serialize()),
                },
            );

            infallible_wait_for_monero_tx_confirmation(
                &*monero_wallet,
                swap_id,
                "redeem",
                &xmr_redeem_tx,
                1,
                XMR_REDEEM_REPUBLISH_INTERVAL,
            )
            .await;

            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::XmrRedeemed {
                    xmr_redeem_txids: vec![xmr_redeem_tx_hash],
                    xmr_receive_pool: monero_receive_pool.clone(),
                },
            );

            BobState::XmrRedeemed {
                tx_lock_id: state.tx_lock_id(),
            }
        }
        BobState::WaitingForCancelTimelockExpiration {
            state,
            monero_wallet_restore_blockheight,
        } => {
            tracing::info!("Waiting for cancel timelock to expire");

            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::WaitingForCancelTimelockExpiration,
            );

            let (tx_lock_status, tx_early_refund_status): (
                bitcoin_wallet::Subscription,
                bitcoin_wallet::Subscription,
            ) = tokio::join!(
                bitcoin_wallet.subscribe_to(Box::new(state.tx_lock.clone())),
                bitcoin_wallet.subscribe_to(Box::new(state.construct_tx_early_refund()))
            );

            select! {
                result = tx_lock_status.wait_until_confirmed_with(state.cancel_timelock) => {
                    result?;
                    BobState::CancelTimelockExpired(state.cancel(monero_wallet_restore_blockheight))
                }
                _ = tx_early_refund_status.wait_until_seen() => {
                    BobState::BtcEarlyRefundPublished(state.cancel(monero_wallet_restore_blockheight))
                },
            }
        }
        BobState::CancelTimelockExpired(state6) => {
            event_emitter
                .emit_swap_progress_event(swap_id, TauriSwapProgressEvent::CancelTimelockExpired);

            let bitcoin_wallet_for_retry = bitcoin_wallet.clone();
            let monero_wallet_for_retry = monero_wallet.clone();
            let state6_for_retry = state6.clone();
            retry(
                "Check for tx_redeem, tx_early_refund and tx_cancel then publish tx_cancel if necessary",
                || {
                    let bitcoin_wallet = bitcoin_wallet_for_retry.clone();
                    let monero_wallet = monero_wallet_for_retry.clone();
                    let state6 = state6_for_retry.clone();
                    async move {

                    if let Some(state5) = check_for_tx_redeem_and_xmr_lock(&state6, &*bitcoin_wallet, &*monero_wallet).await.context("Failed to check for existence of tx_redeem before cancelling").map_err(backoff::Error::transient)? {
                        return Ok(BobState::BtcRedeemed(state5));
                    }

                    if state6.check_for_tx_early_refund(&*bitcoin_wallet).await.context("Failed to check for existence of tx_early_refund before cancelling").map_err(backoff::Error::transient)?.is_some() {
                        return Ok(BobState::BtcEarlyRefundPublished(state6.clone()));
                    }

                    if state6.check_for_tx_cancel(&*bitcoin_wallet).await.context("Failed to check for existence of tx_cancel before cancelling").map_err(backoff::Error::transient)?.is_some() {
                        return Ok(BobState::BtcCancelPublished(state6.clone()));
                    }

                    state6.submit_tx_cancel(&*bitcoin_wallet).await.context("Failed to submit tx_cancel after ensuring both tx_early_refund and tx_cancel are not present").map_err(backoff::Error::transient)?;

                    Ok(BobState::BtcCancelPublished(state6))
                    }
                },
                None,
                None,
            )
            .await
            .expect("we never stop retrying to check for tx_redeem, tx_early_refund and tx_cancel then publishing tx_cancel if necessary")
        }
        BobState::BtcCancelPublished(state) => {
            let bitcoin_wallet_for_retry = bitcoin_wallet.clone();
            let monero_wallet_for_retry = monero_wallet.clone();
            let state_for_retry = state.clone();
            let redeem_state = retry(
                "Checking for Bitcoin redeem transaction after tx_cancel was published",
                || {
                    let bitcoin_wallet = bitcoin_wallet_for_retry.clone();
                    let monero_wallet = monero_wallet_for_retry.clone();
                    let state = state_for_retry.clone();

                    async move {
                        check_for_tx_redeem_and_xmr_lock(&state, &*bitcoin_wallet, &*monero_wallet)
                            .await
                            .context("Failed to check for existence of tx_redeem after tx_cancel was published")
                            .map_err(backoff::Error::transient)
                    }
                },
                None,
                None,
            )
            .await?;

            if let Some(state5) = redeem_state {
                return Ok(BobState::BtcRedeemed(state5));
            }

            let btc_cancel_txid = state.construct_tx_cancel()?.txid();
            let tx_early_refund = state.construct_tx_early_refund();
            let tx_early_refund_txid = tx_early_refund.txid();
            let btc_finality_confirmations = env_config.bitcoin_finality_confirmations;

            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::BtcCancelPublished {
                    btc_cancel_txid,
                    btc_cancel_confirmations: 0,
                    btc_cancel_target_confirmations: btc_finality_confirmations,
                },
            );

            let tx_cancel_for_sub = state.construct_tx_cancel()?;
            let (tx_cancel_sub, tx_early_refund_sub): (
                bitcoin_wallet::Subscription,
                bitcoin_wallet::Subscription,
            ) = tokio::join!(
                bitcoin_wallet.subscribe_to(Box::new(tx_cancel_for_sub)),
                bitcoin_wallet.subscribe_to(Box::new(tx_early_refund)),
            );

            let tx_cancel_confirmed = tx_cancel_sub.wait_until(|status| {
                let bitcoin_wallet::primitives::ScriptStatus::Confirmed(confirmed) = status else {
                    return false;
                };
                event_emitter.emit_swap_progress_event(
                    swap_id,
                    TauriSwapProgressEvent::BtcCancelPublished {
                        btc_cancel_txid,
                        btc_cancel_confirmations: confirmed.confirmations(),
                        btc_cancel_target_confirmations: btc_finality_confirmations,
                    },
                );
                confirmed.meets_target(btc_finality_confirmations)
            });

            select! {
                _ = tx_cancel_confirmed => {
                    event_emitter.emit_swap_progress_event(
                        swap_id,
                        TauriSwapProgressEvent::BtcCancelled { btc_cancel_txid },
                    );

                    BobState::BtcCancelled(state)
                },
                _ = tx_early_refund_sub.wait_until_final() => {
                    tracing::info!(%tx_early_refund_txid, "Alice refunded us our Bitcoin early while waiting for TxCancel confirmation");

                    event_emitter.emit_swap_progress_event(
                        swap_id,
                        TauriSwapProgressEvent::BtcEarlyRefunded { btc_early_refund_txid: tx_early_refund_txid },
                    );

                    BobState::BtcEarlyRefunded(state)
                },
                state5 = wait_for_tx_redeem_and_xmr_lock(&state, &*bitcoin_wallet, &*monero_wallet) => {
                    BobState::BtcRedeemed(state5)
                },
            }
        }
        BobState::BtcCancelled(state) => {
            let btc_cancel_txid = state.construct_tx_cancel()?.txid();

            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::BtcCancelled { btc_cancel_txid },
            );

            let bitcoin_wallet_for_retry = bitcoin_wallet.clone();
            let state_for_retry = state.clone();

            retry(
                "Check timelocks and try to refund",
                || {
                    let bitcoin_wallet = bitcoin_wallet_for_retry.clone();
                    let state = state_for_retry.clone();
                    async move {
                        match state.expired_timelock(&*bitcoin_wallet).await.map_err(backoff::Error::transient)? {
                            ExpiredTimelocks::None { .. } => {
                                return Err(backoff::Error::Permanent(anyhow::anyhow!(
                                    "Internal error: canceled state reached before cancel timelock was expired"
                                )))
                            }
                            ExpiredTimelocks::Punish => {
                                let tx_punish = state.construct_tx_punish().map_err(backoff::Error::transient)?;
                                let punish_txid = tx_punish.id();

                                if bitcoin_wallet.get_raw_transaction(punish_txid).await.map_err(backoff::Error::transient)?.is_some() {
                                    tracing::info!(%punish_txid, "Punish timelock expired and punish transaction has been found on the chain");
                                    return Ok(BobState::BtcPunished { tx_lock_id: state.tx_lock_id(), state });
                                }

                                tracing::debug!("Punish timelock expired but punish tx not found, attempting refund");
                            }
                            ExpiredTimelocks::Cancel { .. } => {
                                tracing::debug!("Cancel timelock expired, attempting refund");
                            }
                            ExpiredTimelocks::WaitingForRemainingRefund { .. } =>
                                return Ok(BobState::WaitingForReclaimTimelockExpiration(state)),
                            ExpiredTimelocks::RemainingRefund =>
                                return Ok(BobState::BtcPartiallyRefunded(state)),
                        }

                        let (tx_refund, refund_type) = state.construct_best_bitcoin_refund_tx().context("Couldn't construct best Bitcoin refund transaction").map_err(backoff::Error::transient)?;
                        bitcoin_wallet.ensure_broadcasted(tx_refund, &refund_type.to_string()).await.map_err(|e| backoff::Error::transient(e.context("Couldn't publish best refund transaction")))?;

                        let next_state = match refund_type {
                            RefundType::Full => BobState::BtcRefundPublished(state),
                            RefundType::Partial { .. } => BobState::BtcPartialRefundPublished(state)
                        };

                        Ok(next_state)
                    }
                },
                None,
                None,
            )
            .await
            .expect("we never stop retrying to refund")
        }
        BobState::BtcRefundPublished(state) => {
            let signed_tx_refund = state.signed_full_refund_transaction()?;

            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::BtcRefundPublished {
                    btc_refund_txid: signed_tx_refund.compute_txid(),
                },
            );

            let tx_refund = state.construct_tx_refund()?;
            let tx_early_refund = state.construct_tx_early_refund();

            let (tx_refund_status, tx_early_refund_status): (
                bitcoin_wallet::Subscription,
                bitcoin_wallet::Subscription,
            ) = tokio::join!(
                bitcoin_wallet.subscribe_to(Box::new(tx_refund.clone())),
                bitcoin_wallet.subscribe_to(Box::new(tx_early_refund.clone())),
            );

            select! {
                _ = tx_refund_status.wait_until_final() => {
                    let tx_refund_txid = tx_refund.txid();

                    event_emitter.emit_swap_progress_event(
                        swap_id,
                        TauriSwapProgressEvent::BtcRefunded { btc_refund_txid: tx_refund_txid },
                    );

                    BobState::BtcRefunded(state)
                },
                _ = tx_early_refund_status.wait_until_final() => {
                    let tx_early_refund_txid = tx_early_refund.txid();

                    tracing::info!(%tx_early_refund_txid, "Alice refunded us our Bitcoin early");

                    event_emitter.emit_swap_progress_event(
                        swap_id,
                        TauriSwapProgressEvent::BtcEarlyRefunded { btc_early_refund_txid: tx_early_refund_txid },
                    );

                    BobState::BtcEarlyRefunded(state)
                },
                infallible = keep_bitcoin_tx_published(&*bitcoin_wallet, swap_id, "full btc refund", signed_tx_refund, BTC_REFUND_REPUBLISH_INTERVAL) => match infallible {},
            }
        }
        BobState::BtcEarlyRefundPublished(state) => {
            let tx_early_refund_tx = state.construct_tx_early_refund();
            let tx_early_refund_txid = tx_early_refund_tx.txid();

            tracing::info!(%tx_early_refund_txid, "Alice has refunded us our Bitcoin early");

            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::BtcEarlyRefundPublished {
                    btc_early_refund_txid: tx_early_refund_txid,
                },
            );

            let (tx_lock_status, tx_early_refund_status): (
                bitcoin_wallet::Subscription,
                bitcoin_wallet::Subscription,
            ) = tokio::join!(
                bitcoin_wallet.subscribe_to(Box::new(state.tx_lock.clone())),
                bitcoin_wallet.subscribe_to(Box::new(tx_early_refund_tx.clone())),
            );

            select! {
                result = tx_early_refund_status.wait_until_final() => {
                    result?;

                    event_emitter.emit_swap_progress_event(
                        swap_id,
                        TauriSwapProgressEvent::BtcEarlyRefunded { btc_early_refund_txid: tx_early_refund_txid },
                    );

                    BobState::BtcEarlyRefunded(state)
                },
                _ = tx_lock_status.wait_until_confirmed_with(state.cancel_timelock) => {
                    BobState::CancelTimelockExpired(state)
                },
            }
        }
        BobState::BtcPartialRefundPublished(state) => {
            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::BtcPartialRefundPublished {
                    btc_partial_refund_txid: state.construct_tx_partial_refund()?.txid(),
                    btc_lock_amount: state.tx_lock.lock_amount(),
                    btc_amnesty_amount: state.btc_amnesty_amount.unwrap_or(bitcoin::Amount::ZERO),
                },
            );

            let tx_partial_refund = state.construct_tx_partial_refund()?;
            let signed_tx_partial_refund = state.signed_partial_refund_transaction()?;
            let tx_early_refund = state.construct_tx_early_refund();

            let (tx_partial_refund_status, tx_early_refund_status) = tokio::join!(
                bitcoin_wallet.subscribe_to(Box::new(tx_partial_refund.clone())),
                bitcoin_wallet.subscribe_to(Box::new(tx_early_refund.clone())),
            );

            select! {
                _ = tx_partial_refund_status.wait_until_final() => {
                    tracing::info!("TxPartialRefund has been confirmed");
                    BobState::BtcPartiallyRefunded(state)
                }
                _ = tx_early_refund_status.wait_until_final() => {
                    tracing::info!("TxEarlyRefund has been confirmed");
                    event_emitter.emit_swap_progress_event(
                        swap_id,
                        TauriSwapProgressEvent::BtcEarlyRefunded { btc_early_refund_txid: tx_early_refund.txid() },
                    );
                    BobState::BtcEarlyRefunded(state)
                }
                infallible = keep_bitcoin_tx_published(&*bitcoin_wallet, swap_id, "partial btc refund", signed_tx_partial_refund, BTC_REFUND_REPUBLISH_INTERVAL) => match infallible {},
            }
        }
        BobState::BtcPartiallyRefunded(state) => {
            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::BtcPartiallyRefunded {
                    btc_partial_refund_txid: state.construct_tx_partial_refund()?.txid(),
                    btc_lock_amount: state.tx_lock.lock_amount(),
                    btc_amnesty_amount: state.btc_amnesty_amount.unwrap_or(bitcoin::Amount::ZERO),
                },
            );

            BobState::WaitingForReclaimTimelockExpiration(state)
        }
        BobState::BtcRefunded(state) => {
            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::BtcRefunded {
                    btc_refund_txid: state.signed_full_refund_transaction()?.compute_txid(),
                },
            );

            BobState::BtcRefunded(state)
        }
        BobState::BtcReclaimPublished(state) => {
            let tx_amnesty = state
                .construct_tx_amnesty()
                .context("Couldn't construct Bitcoin amnesty transaction")?;

            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::BtcAmnestyPublished {
                    btc_amnesty_txid: tx_amnesty.txid(),
                    btc_lock_amount: state.tx_lock.lock_amount(),
                    btc_amnesty_amount: state.btc_amnesty_amount.unwrap_or(bitcoin::Amount::ZERO),
                },
            );

            let subscription = bitcoin_wallet
                .subscribe_to(Box::new(tx_amnesty.clone()))
                .await;

            retry(
                "Waiting for Bitcoin amnesty transaction to be published by Alice",
                || async {
                    subscription
                        .clone()
                        .wait_until_final()
                        .await
                        .context("Failed to wait for Bitcoin amnesty transaction to be confirmed")
                        .map_err(backoff::Error::transient)?;

                    event_emitter.emit_swap_progress_event(
                        swap_id,
                        TauriSwapProgressEvent::BtcAmnestyReceived {
                            btc_amnesty_txid: state.construct_tx_amnesty()?.txid(),
                            btc_lock_amount: state.tx_lock.lock_amount(),
                            btc_amnesty_amount: state
                                .btc_amnesty_amount
                                .unwrap_or(bitcoin::Amount::ZERO),
                        },
                    );

                    Ok(BobState::BtcReclaimConfirmed(state.clone()))
                },
                None,
                None,
            )
            .await
            .context("Failed to wait for Bitcoin amnesty transaction to be confirmed")?
        }
        BobState::BtcPunished {
            state,
            tx_lock_id: _,
        } => {
            tracing::info!("You have been punished for not refunding in time");
            event_emitter.emit_swap_progress_event(swap_id, TauriSwapProgressEvent::BtcPunished);
            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::AttemptingCooperativeRedeem,
            );

            tracing::info!("Attempting to cooperatively redeem XMR after being punished");
            let response = event_loop_handle.request_cooperative_xmr_redeem().await;

            match response {
                Ok(Fullfilled {
                    s_a,
                    lock_transfer_proof,
                    ..
                }) => {
                    tracing::info!(
                        "Alice has accepted our request to cooperatively redeem the XMR"
                    );

                    let state5 =
                        match state.attempt_cooperative_redeem(s_a, lock_transfer_proof.into()) {
                            Ok(state5) => state5,
                            Err(error) => {
                                event_emitter.emit_swap_progress_event(
                                    swap_id,
                                    TauriSwapProgressEvent::CooperativeRedeemRejected {
                                        reason: error.to_string(),
                                    },
                                );

                                return Err(error).context(
                                    "Alice revealed an invalid key for cooperative XMR redeem",
                                );
                            }
                        };

                    let event_emitter_for_callback = event_emitter.clone();

                    common::infallible_wait_for_xmr_lock_confirmation(
                        &*monero_wallet,
                        state5.lock_transfer_proof.tx_hash(),
                        10,
                        Some(Arc::new(
                            move |(
                                xmr_lock_txid,
                                xmr_lock_tx_confirmations,
                                xmr_lock_tx_target_confirmations,
                            )| {
                                event_emitter_for_callback.emit_swap_progress_event(
                                    swap_id,
                                    TauriSwapProgressEvent::WaitingForXmrConfirmationsBeforeRedeem {
                                        xmr_lock_txid,
                                        xmr_lock_tx_confirmations,
                                        xmr_lock_tx_target_confirmations,
                                    },
                                );
                            },
                        ) as ConfirmationListener),
                    )
                    .await
                    .context("Failed to wait for Monero lock transaction to be confirmed")?;

                    match retry(
                        "Constructing Monero redeem transaction",
                        || async {
                            state5
                                .clone()
                                .construct_xmr_redeem_transaction(
                                    &*monero_wallet,
                                    swap_id,
                                    monero_receive_pool.clone(),
                                )
                                .await
                                .map_err(backoff::Error::transient)
                        },
                        Some(Duration::from_secs(5 * 60)),
                        None,
                    )
                    .await
                    .context("Failed to construct Monero redeem transaction")
                    {
                        Ok(xmr_redeem_tx) => {
                            return Ok(BobState::XmrRedeemConstructed {
                                state: state5,
                                xmr_redeem_tx,
                            });
                        }
                        Err(error) => {
                            event_emitter.emit_swap_progress_event(
                                swap_id,
                                TauriSwapProgressEvent::CooperativeRedeemRejected {
                                    reason: error.to_string(),
                                },
                            );

                            let err: std::result::Result<_, anyhow::Error> =
                                Err(error).context("Failed to redeem XMR with revealed XMR key");

                            return err;
                        }
                    }
                }
                Ok(Rejected { reason, .. }) => {
                    let err = Err(reason.clone())
                        .context("Alice rejected our request for cooperative XMR redeem");

                    event_emitter.emit_swap_progress_event(
                        swap_id,
                        TauriSwapProgressEvent::CooperativeRedeemRejected {
                            reason: reason.to_string(),
                        },
                    );

                    tracing::error!(
                        %reason,
                        "Alice rejected our request for cooperative XMR redeem"
                    );

                    return err;
                }
                Err(error) => {
                    tracing::error!(
                        %error,
                        "Failed to request cooperative XMR redeem from Alice"
                    );

                    event_emitter.emit_swap_progress_event(
                        swap_id,
                        TauriSwapProgressEvent::CooperativeRedeemRejected {
                            reason: error.to_string(),
                        },
                    );

                    return Err(error)
                        .context("Failed to request cooperative XMR redeem from Alice");
                }
            };
        }
        BobState::BtcEarlyRefunded(state) => {
            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::BtcEarlyRefunded {
                    btc_early_refund_txid: state.construct_tx_early_refund().txid(),
                },
            );
            BobState::BtcEarlyRefunded(state)
        }
        BobState::BtcReclaimConfirmed(state) => {
            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::BtcAmnestyReceived {
                    btc_amnesty_txid: state.construct_tx_amnesty()?.txid(),
                    btc_lock_amount: state.tx_lock.lock_amount(),
                    btc_amnesty_amount: state.btc_amnesty_amount.unwrap_or(bitcoin::Amount::ZERO),
                },
            );
            BobState::BtcReclaimConfirmed(state)
        }
        BobState::WaitingForReclaimTimelockExpiration(state) => {
            let tx_partial_refund = state.construct_tx_partial_refund()?;

            let remaining_refund_timelock = state.remaining_refund_timelock.context(
                "Can't wait for remaining refund timelock because remaining_refund_timelock is missing",
            )?;

            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::WaitingForEarnestDepositTimelockExpiration {
                    btc_partial_refund_txid: tx_partial_refund.txid(),
                    btc_lock_amount: state.tx_lock.lock_amount(),
                    btc_amnesty_amount: state.btc_amnesty_amount.unwrap_or(bitcoin::Amount::ZERO),
                    target_blocks: remaining_refund_timelock.into(),
                    blocks_until_expiry: remaining_refund_timelock.into(),
                },
            );

            retry("Wait for reclaim timelock expiration", || {
                let state = state.clone();
                let bitcoin_wallet = bitcoin_wallet.clone();
                let event_emitter = event_emitter.clone();
                let tx_partial_refund = tx_partial_refund.clone();

                async move {
                    let tx_withhold = state.construct_tx_withhold()
                        .map_err(backoff::Error::transient)?;

                    let (tx_partial_refund_status, tx_withhold_status) = tokio::join!(
                        bitcoin_wallet.subscribe_to(Box::new(tx_partial_refund.clone())),
                        bitcoin_wallet.subscribe_to(Box::new(tx_withhold)),
                    );

                    let timelock_expired_future = tx_partial_refund_status.wait_until(|status| {
                        event_emitter.emit_swap_progress_event(
                            swap_id,
                            TauriSwapProgressEvent::WaitingForEarnestDepositTimelockExpiration {
                                btc_partial_refund_txid: tx_partial_refund.txid(),
                                btc_lock_amount: state.tx_lock.lock_amount(),
                                btc_amnesty_amount: state.btc_amnesty_amount.unwrap_or(bitcoin::Amount::ZERO),
                                target_blocks: remaining_refund_timelock.into(),
                                blocks_until_expiry: status.blocks_left_until(remaining_refund_timelock),
                            },
                        );

                        status.is_confirmed_with(remaining_refund_timelock.0)
                    });

                    select! {
                        result = timelock_expired_future => {
                            result.map_err(backoff::Error::transient)?;
                            tracing::info!("Remaining refund timelock expired, can now publish TxReclaim");
                            Ok(BobState::ReclaimTimelockExpired(state))
                        }
                        _ = tx_withhold_status.wait_until_seen() => {
                            tracing::info!("Alice published TxWithhold, amnesty output is being burnt");
                            Ok(BobState::BtcWithholdPublished(state))
                        }
                    }
                }
            }, None, None).await?
        }
        BobState::ReclaimTimelockExpired(state) => {
            retry("Reclaim anti-spam deposit", || {
                let state = state.clone();
                let bitcoin_wallet = bitcoin_wallet.clone();

                async move {
                    let tx_withhold = state.construct_tx_withhold()
                        .map_err(backoff::Error::transient)?;
                    let tx_withhold_status = bitcoin_wallet.status_of_script(&tx_withhold).await.map_err(backoff::Error::transient)?;

                    if tx_withhold_status.has_been_seen() {
                        tracing::info!("TxWithhold was already published, transitioning to BtcWithholdPublished");
                        return Ok(BobState::BtcWithholdPublished(state));
                    }

                    let transaction = state.signed_amnesty_transaction()
                        .context("Couldn't construct Bitcoin amnesty transaction")
                        .map_err(backoff::Error::transient)?;
                    bitcoin_wallet.ensure_broadcasted(transaction, "reclaim")
                        .await
                        .context("Couldn't ensure broadcast of Bitcoin amnesty transaction")
                        .map_err(backoff::Error::transient)?;

                    Ok(BobState::BtcReclaimPublished(state))
                }
            }, None, None).await?
        }
        BobState::BtcWithholdPublished(state) => {
            let tx_withhold = state.construct_tx_withhold()?;
            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::BtcWithholdPublished {
                    btc_withhold_txid: tx_withhold.txid(),
                    btc_lock_amount: state.tx_lock.lock_amount(),
                    btc_amnesty_amount: state.btc_amnesty_amount.unwrap_or(bitcoin::Amount::ZERO),
                },
            );

            retry(
                "Wait for TxWithhold confirmation",
                || {
                    let state = state.clone();
                    let bitcoin_wallet = bitcoin_wallet.clone();

                    async move {
                        let tx_withhold = state
                            .construct_tx_withhold()
                            .map_err(backoff::Error::transient)?;
                        let subscription = bitcoin_wallet.subscribe_to(Box::new(tx_withhold)).await;

                        subscription
                            .wait_until_final()
                            .await
                            .context("Failed to wait for TxWithhold confirmation")
                            .map_err(backoff::Error::transient)?;

                        tracing::info!("TxWithhold confirmed, amnesty output is burnt");
                        Ok(BobState::BtcWithheld(state))
                    }
                },
                None,
                None,
            )
            .await?
        }
        BobState::BtcWithheld(state) => {
            let tx_withhold = state.construct_tx_withhold()?;
            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::BtcWithheld {
                    btc_withhold_txid: tx_withhold.txid(),
                    btc_lock_amount: state.tx_lock.lock_amount(),
                    btc_amnesty_amount: state.btc_amnesty_amount.unwrap_or(bitcoin::Amount::ZERO),
                },
            );

            let tx_mercy = state.construct_tx_mercy()?;

            let mercy_status = bitcoin_wallet
                .status_of_script(&tx_mercy)
                .await
                .context("Failed to check TxMercy status")?;

            if mercy_status.has_been_seen() {
                BobState::BtcMercyPublished(state)
            } else {
                BobState::BtcWithheld(state)
            }
        }
        BobState::BtcMercyPublished(state) => {
            let tx_mercy = state.construct_tx_mercy()?;
            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::BtcMercyPublished {
                    btc_mercy_txid: tx_mercy.txid(),
                    btc_lock_amount: state.tx_lock.lock_amount(),
                    btc_amnesty_amount: state.btc_amnesty_amount.unwrap_or(bitcoin::Amount::ZERO),
                },
            );

            retry(
                "Wait for TxMercy confirmation",
                || {
                    let state = state.clone();
                    let bitcoin_wallet = bitcoin_wallet.clone();

                    async move {
                        let tx_mercy = state
                            .construct_tx_mercy()
                            .map_err(backoff::Error::transient)?;
                        let subscription = bitcoin_wallet.subscribe_to(Box::new(tx_mercy)).await;

                        subscription
                            .wait_until_final()
                            .await
                            .context("Failed to wait for TxMercy confirmation")
                            .map_err(backoff::Error::transient)?;

                        tracing::info!("TxMercy confirmed, received withheld funds back");
                        Ok(BobState::BtcMercyConfirmed(state))
                    }
                },
                None,
                None,
            )
            .await?
        }
        BobState::BtcMercyConfirmed(state) => {
            let tx_mercy = state.construct_tx_mercy()?;
            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::BtcMercyConfirmed {
                    btc_mercy_txid: tx_mercy.txid(),
                    btc_lock_amount: state.tx_lock.lock_amount(),
                    btc_amnesty_amount: state.btc_amnesty_amount.unwrap_or(bitcoin::Amount::ZERO),
                },
            );
            BobState::BtcMercyConfirmed(state)
        }
        BobState::SafelyAborted => BobState::SafelyAborted,
        BobState::XmrRedeemed { tx_lock_id } => {
            event_emitter.emit_swap_progress_event(
                swap_id,
                TauriSwapProgressEvent::XmrRedeemed {
                    xmr_redeem_txids: vec![],
                    xmr_receive_pool: monero_receive_pool.clone(),
                },
            );
            BobState::XmrRedeemed { tx_lock_id }
        }
    })
}

async fn publish_lock(
    bitcoin_wallet: &dyn BitcoinWallet,
    tx_lock_signed: &bitcoin::Transaction,
    tx_lock: &bitcoin::TxLock,
    min_confirmations: u32,
) -> Result<bool> {
    if wallet_spent_lock_input(bitcoin_wallet, tx_lock, min_confirmations).await? {
        return Ok(false);
    }

    let Err(publish_error) = retry(
        "Publish Bitcoin lock transaction",
        || async {
            bitcoin_wallet
                .ensure_broadcasted(tx_lock_signed.clone(), "lock")
                .await
                .map_err(backoff::Error::transient)?;

            Ok(())
        },
        Duration::from_secs(5 * 60),
        None,
    )
    .await
    else {
        return Ok(true);
    };

    if wallet_spent_lock_input(bitcoin_wallet, tx_lock, min_confirmations).await? {
        return Ok(false);
    }

    Err(publish_error).context("Failed to publish Bitcoin lock transaction")
}

async fn wallet_spent_lock_input(
    bitcoin_wallet: &dyn BitcoinWallet,
    tx_lock: &bitcoin::TxLock,
    min_confirmations: u32,
) -> Result<bool> {
    for spend in wallet_spends_of_lock_inputs(bitcoin_wallet, tx_lock).await? {
        let txid = spend.0;
        let status = bitcoin_wallet
            .status_of_script(&spend)
            .await
            .with_context(|| format!("Failed to get the status of Bitcoin transaction {txid}"))?;

        tracing::warn!(
            %txid,
            %status,
            min_confirmations,
            "A transaction of our wallet spends an input of the Bitcoin lock transaction"
        );

        if status.is_confirmed_with(min_confirmations) {
            return Ok(true);
        }
    }

    Ok(false)
}

async fn wallet_spends_of_lock_inputs(
    bitcoin_wallet: &dyn BitcoinWallet,
    tx_lock: &bitcoin::TxLock,
) -> Result<Vec<(bitcoin::Txid, ::bitcoin::ScriptBuf)>> {
    let lock_txid = tx_lock.txid();
    let psbt = tx_lock.as_psbt();
    let lock_inputs = psbt.unsigned_tx.input.iter().zip(&psbt.inputs);

    let wallet_transactions = bitcoin_wallet
        .wallet_spending_transactions()
        .await
        .context("Failed to list the transactions of the Bitcoin wallet")?;

    let mut spends = Vec::new();
    for transaction in wallet_transactions {
        let txid = transaction.compute_txid();
        if txid == lock_txid {
            continue;
        }

        let Some((_, spent)) = lock_inputs.clone().find(|(lock_input, _)| {
            transaction
                .input
                .iter()
                .any(|input| input.previous_output == lock_input.previous_output)
        }) else {
            continue;
        };
        let spent_script = spent
            .witness_utxo
            .as_ref()
            .context("An input of the Bitcoin lock transaction has no witness UTXO")?
            .script_pubkey
            .clone();

        spends.push((txid, spent_script));
    }

    Ok(spends)
}

const HERMES_REPUBLISH_INTERVAL: Duration = Duration::from_secs(120);

const HERMES_CONSTRUCT_INNER_RETRY: Duration = Duration::from_secs(45);

async fn construct_hermes_tx(
    monero_wallet: &dyn MoneroWallet,
    state: &State4,
    env_config: &env::Config,
) -> Result<monero_oxide_wallet::transaction::Transaction> {
    let message = crate::hermes::encode_encrypted_signature(&state.tx_redeem_encsig())
        .context("Failed to encode the encrypted signature into a Hermes message")?;
    let lock_tx_hash = state.lock_transfer_proof().tx_hash();

    monero_wallet
        .wait_until_confirmed(
            &lock_tx_hash,
            env_config.monero_finality_confirmations,
            None,
        )
        .await
        .context("Failed to wait for the Hermes funding output to become spendable")?;

    let data = message.to_arbitrary_data(
        zeroize::Zeroizing::new(state.private_view_key().0.scalar),
        &mut rand::rngs::OsRng,
    );

    let inner_retry = backoff::ExponentialBackoffBuilder::new()
        .with_max_elapsed_time(Some(HERMES_CONSTRUCT_INNER_RETRY))
        .build();

    monero_wallet
        .construct_data_tx(
            &lock_tx_hash,
            state.hermes_wallet_spend_key(),
            state.private_view_key(),
            state.hermes_wallet_address(env_config.monero_network),
            data,
            Some(inner_retry),
        )
        .await
        .context("Failed to construct the Hermes data transaction")
}

async fn publish_hermes_tx(
    monero_wallet: &dyn MoneroWallet,
    hermes_tx: &monero_oxide_wallet::transaction::Transaction,
) -> Result<()> {
    let hermes_tx_hash = monero::TxHash::from_tx(hermes_tx);

    if monero_wallet
        .is_transaction_present(&hermes_tx_hash)
        .await
        .context("Failed to check whether the Hermes transaction is already present on chain")?
    {
        return Ok(());
    }

    monero_wallet
        .publish_transaction(hermes_tx)
        .await
        .context("Failed to publish the Hermes transaction")?;

    tracing::info!(%hermes_tx_hash, "Published encrypted signature via Hermes");

    Ok(())
}

async fn advance_hermes(
    monero_wallet: &dyn MoneroWallet,
    swap_id: Uuid,
    state: &State4,
    env_config: &env::Config,
    hermes: &HermesProgress,
) -> HermesProgress {
    retry(
        "Advancing the Hermes channel",
        || async {
            match hermes {
                HermesProgress::None => Ok(HermesProgress::Constructing),
                HermesProgress::Constructing => {
                    let hermes_tx = construct_hermes_tx(monero_wallet, state, env_config)
                        .await
                        .map_err(backoff::Error::transient)?;
                    Ok(HermesProgress::Constructed(hermes_tx))
                }
                HermesProgress::Constructed(hermes_tx) => {
                    publish_hermes_tx(monero_wallet, hermes_tx)
                        .await
                        .map_err(backoff::Error::transient)?;
                    Ok(HermesProgress::Published(hermes_tx.clone()))
                }
                HermesProgress::Published(hermes_tx) => {
                    infallible_wait_for_monero_tx_confirmation(
                        monero_wallet,
                        swap_id,
                        "hermes",
                        hermes_tx,
                        1,
                        HERMES_REPUBLISH_INTERVAL,
                    )
                    .await;
                    Ok(HermesProgress::Confirmed(hermes_tx.clone()))
                }
                HermesProgress::Confirmed(_) => {
                    std::future::pending::<Result<HermesProgress, backoff::Error<anyhow::Error>>>()
                        .await
                }
            }
        },
        None,
        Duration::from_secs(60),
    )
    .await
    .expect("we never stop retrying to advance the Hermes channel")
}
