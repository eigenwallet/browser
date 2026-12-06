use super::admission::admit_maker;
use super::driver::{driver_swap, finish_driver_run};
use super::{parse_refund_address, PreparedSwap, Session, StartSwapError};
use anyhow::{bail, Context, Result};
use moksha_monero_wallet::BrowserMoneroWallet;
use moksha_p2p::transport::MakerAddress;
use moksha_protocol::{Emitter, MoneroNodeUrl};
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
    )
    .await?;

    admit_maker(&mut session.handle, &maker, emitter).await?;

    let emitter = Arc::new(emitter.clone()) as Arc<dyn SwapProgressEmitter>;
    let swap = driver_swap(session, swap, swap_id, prepared, Some(emitter))?;

    let state = swap_bob::run(swap).await?;
    finish_driver_run(swap_id, state);
    Ok(())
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
    let bitcoin_refund_address =
        parse_refund_address(session.wallet.network(), bitcoin_refund_address)?;
    let monero_receive_pool = monero_redeem_address.into();
    let monero_wallet = monero_wallet(monero_nodes, monero_redeem_address).await?;

    tracing::info!(
        target: "moksha_engine",
        price_sats = quote.price.to_sat(),
        btc_sats,
        "Quoted; negotiating the swap",
    );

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
