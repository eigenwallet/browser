use super::driver::{driver_swap, finish_driver_run, SwapHandleRelease};
use super::session::session;
use super::{PreparedSwap, Session};
use anyhow::{bail, Context, Result};
use moksha_monero_wallet::BrowserMoneroWallet;
use moksha_p2p::transport::MakerAddress;
use moksha_protocol::Emitter;
use std::sync::Arc;
use swap_bob::SwapProgressEmitter;
use swap_machine::common::{Database, State};
use uuid::Uuid;

pub(super) async fn resume_attempt<E>(
    swap_id: Uuid,
    monero_nodes: &[String],
    disabled: swap_bob::DisabledProtocols,
    emitter: E,
    releases: SwapHandleRelease,
) -> Result<()>
where
    E: Emitter + SwapProgressEmitter + swap_bob::EventLoopEmitter + Clone + 'static,
{
    emitter.emit_swap_progress_event(
        swap_id,
        swap_bob::progress::TauriSwapProgressEvent::Resuming,
    );
    let mut session = session(disabled, &emitter).await?;
    releases.install(session.handle.clone(), swap_id)?;
    let outcome = async {
        let (swap, prepared) = prepare_resumed_swap(&mut session, swap_id, monero_nodes).await?;
        let emitter = Arc::new(emitter.clone()) as Arc<dyn SwapProgressEmitter>;
        let swap = driver_swap(session, swap, swap_id, prepared, Some(emitter))?;

        let state = swap_bob::run(swap).await?;
        finish_driver_run(swap_id, state);
        Ok(())
    }
    .await;
    releases.release(swap_id).await;
    outcome
}

pub(super) async fn prepare_resumed_swap(
    session: &mut Session,
    swap_id: Uuid,
    monero_nodes: &[String],
) -> Result<(swap_bob::SwapEventLoopHandle, PreparedSwap)> {
    let maker = session.db.get_peer_id(swap_id).await?;
    let maker_addresses = session.db.get_addresses(maker).await?;

    if maker_addresses.is_empty() {
        tracing::debug!(%swap_id, peer_id = %maker, "No maker address is stored for this swap");
    }

    let maker = MakerAddress {
        peer_id: maker,
        multiaddrs: maker_addresses,
    };
    for address in &maker.multiaddrs {
        session
            .handle
            .queue_peer_address(maker.peer_id, address.clone())
            .await
            .context("Could not restore the maker's address")?;
    }

    let monero_receive_pool = session.db.get_monero_address_pool(swap_id).await?;
    let monero_redeem_address = monero_receive_pool
        .iter()
        .find_map(|labeled| labeled.address())
        .with_context(|| format!("No concrete Monero receive address stored for swap {swap_id}"))?;
    let monero_wallet: Arc<dyn swap_bob::MoneroWallet> = Arc::new(BrowserMoneroWallet::new(
        monero_nodes,
        monero_redeem_address,
    ));

    let State::Bob(state) = session.db.get_state(swap_id).await? else {
        bail!("Swap {swap_id} is a maker's swap, not a taker's");
    };

    tracing::info!(target: "moksha_engine", %swap_id, %state, "Resuming the swap");

    let swap = session
        .handle
        .swap_handle(maker.peer_id, swap_id)
        .await
        .context("Could not open a swap channel to the maker")?;

    Ok((
        swap,
        PreparedSwap {
            state,
            monero_wallet,
            monero_receive_pool,
        },
    ))
}
