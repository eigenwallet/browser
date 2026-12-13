use super::admission::admit_maker;
use super::driver::{driver_swap, finish_driver_run};
use super::{parse_bitcoin_address, PreparedSwap, Session, StartSwapError};
use crate::channel::emit_swap_start_progress;
use crate::channel::peer_connections::{peer_connection_receiver, PeerConnection};
use anyhow::{bail, Context, Result};
use futures::FutureExt;
use moksha_monero_wallet::BrowserMoneroWallet;
use moksha_p2p::transport::MakerAddress;
use moksha_protocol::{Emitter, FailedMakerDial, MoneroNodeUrl, SwapStartProgress};
use std::sync::Arc;
use swap_bob::SwapProgressEmitter;
use swap_env::env;
use swap_machine::bob::BobState;
use swap_machine::common::Database;
use uuid::Uuid;

fn parse_address(env_config: &env::Config, address: &str) -> Result<monero_address::MoneroAddress> {
    monero_address::MoneroAddress::from_str(env_config.monero_network, address.trim())
        .map_err(|_| StartSwapError::MoneroAddress {
            address: address.trim().to_owned(),
        })
        .map_err(anyhow::Error::from)
}

async fn monero_wallet(
    monero_nodes: &[MoneroNodeUrl],
    monero_receive_address: monero_address::MoneroAddress,
) -> Result<Arc<dyn swap_bob::MoneroWallet>> {
    let wallet = BrowserMoneroWallet::connect(monero_nodes, monero_receive_address).await?;

    Ok(Arc::new(wallet))
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn run_started_swap(
    mut session: Session,
    maker: MakerAddress,
    swap: swap_bob::SwapEventLoopHandle,
    swap_id: Uuid,
    quote: swap_p2p::protocols::quote::BidQuote,
    btc_sats: u64,
    monero_nodes: &[MoneroNodeUrl],
    monero_receive_address: &str,
    bitcoin_refund_address: Option<&str>,
    emitter: &(impl Emitter + SwapProgressEmitter + Clone + 'static),
) -> Result<()> {
    let prepared = prepare_new_swap(
        &session,
        &maker,
        swap_id,
        quote,
        btc_sats,
        monero_nodes,
        monero_receive_address,
        bitcoin_refund_address,
        emitter,
    )
    .await?;

    let mut connection = peer_connection_receiver(maker.peer_id);
    let connection_now = connection.borrow_and_update().clone();
    emit_swap_start_progress(emitter, swap_id, connecting_maker(&connection_now));
    let run = async move {
        admit_maker(&mut session.handle, &maker, emitter).await?;

        let progress_emitter = Arc::new(emitter.clone()) as Arc<dyn SwapProgressEmitter>;
        let swap = driver_swap(session, swap, swap_id, prepared, Some(progress_emitter))?;

        swap_bob::run(swap).await
    }
    .fuse();
    let reports = report_maker_connection(connection, connection_now, swap_id, emitter).fuse();
    futures::pin_mut!(run, reports);
    let state = futures::select_biased! {
        state = run => state?,
        never = reports => match never {},
    };
    finish_driver_run(swap_id, state);
    Ok(())
}

async fn report_maker_connection(
    mut connection: tokio::sync::watch::Receiver<PeerConnection>,
    mut previous: PeerConnection,
    swap_id: Uuid,
    emitter: &impl Emitter,
) -> std::convert::Infallible {
    loop {
        if connection.changed().await.is_err() {
            return futures::future::pending().await;
        }
        let current = connection.borrow_and_update().clone();
        let dropped = previous.connected && !current.connected;
        let failed_dial_changed = failed_dial_number(&current) != failed_dial_number(&previous);
        if dropped || failed_dial_changed {
            emit_swap_start_progress(emitter, swap_id, connecting_maker(&current));
        }
        previous = current;
    }
}

fn failed_dial_number(connection: &PeerConnection) -> Option<u64> {
    connection.failed_dial().map(|failure| failure.number)
}

fn connecting_maker(connection: &PeerConnection) -> SwapStartProgress {
    SwapStartProgress::ConnectingMaker {
        failed_dial: connection.failed_dial().map(|failure| FailedMakerDial {
            error: failure.error.clone(),
            next_dial_at_ms: connection.next_dial_at_ms,
        }),
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn prepare_new_swap(
    session: &Session,
    maker: &MakerAddress,
    swap_id: Uuid,
    quote: swap_p2p::protocols::quote::BidQuote,
    btc_sats: u64,
    monero_nodes: &[MoneroNodeUrl],
    monero_receive_address: &str,
    bitcoin_refund_address: Option<&str>,
    emitter: &impl Emitter,
) -> Result<PreparedSwap> {
    crate::storage::active_wallet()?
        .ensure_durable()
        .await
        .map_err(|error| StartSwapError::StorageNotDurable(error.into()))?;
    let btc = bitcoin::Amount::from_sat(btc_sats);

    if btc < quote.min_quantity || btc > quote.max_quantity {
        bail!(StartSwapError::AmountOutsideLimits {
            min: quote.min_quantity.to_sat(),
            max: quote.max_quantity.to_sat(),
            asked: btc_sats,
        });
    }

    let monero_redeem_address = parse_address(&session.env_config, monero_receive_address)?;
    let bitcoin_refund_address = bitcoin_refund_address
        .map(str::trim)
        .filter(|address| !address.is_empty())
        .map(|address| parse_bitcoin_address(session.wallet.network(), address))
        .transpose()?;
    let monero_receive_pool = monero_redeem_address.into();
    emit_swap_start_progress(emitter, swap_id, SwapStartProgress::ConnectingMoneroNode);
    tracing::debug!(target: "moksha_engine", "Connecting to a Monero node");
    let monero_wallet = monero_wallet(monero_nodes, monero_redeem_address).await?;

    session
        .db
        .insert_swap_metadata(swap_id, maker.peer_id, monero_redeem_address)
        .await
        .context("Could not record this swap's maker and Monero redeem address")?;

    for address in &maker.multiaddrs {
        session
            .db
            .insert_address(maker.peer_id, address.clone())
            .await
            .context("Could not record the maker's address for this swap")?;
    }

    let change_address = session
        .wallet
        .new_address()
        .await
        .context("Could not derive a change address")?;

    emit_swap_start_progress(emitter, swap_id, SwapStartProgress::EstimatingBitcoinFee);
    tracing::debug!(target: "moksha_engine", "Estimating Bitcoin lock fee");
    let tx_apollo_fee = match session.enable_apollo {
        true => Some(
            swap_bob::apollo::estimate_tx_apollo_fee(session.wallet.as_ref())
                .await
                .context("Could not estimate the on-chain backup fee")?,
        ),
        false => None,
    };

    let tx_lock_fee = moksha_bitcoin_wallet::swap_lock_fee(
        &session.bitcoin,
        session.wallet.network(),
        btc,
        change_address.clone(),
        tx_apollo_fee.map(|fee| (change_address.clone(), fee)),
    )
    .await
    .context("Could not estimate the lock transaction fee")?;

    tracing::info!(target: "moksha_engine", "Swap prepared, connecting to the maker");
    Ok(PreparedSwap {
        state: BobState::Started {
            btc_amount: btc,
            change_address,
            refund_address: bitcoin_refund_address,
            tx_lock_fee,
            tx_apollo_fee,
        },
        monero_wallet,
        monero_receive_pool,
    })
}
