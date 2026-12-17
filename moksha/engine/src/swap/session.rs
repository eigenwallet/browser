use super::{env_config, forget_session, EngineSession, Session};
use crate::open_wallet;
use anyhow::{Context, Result};
use moksha_p2p::transport::{self, MakerAddress};
use moksha_protocol::{Emitter, MakerMultiaddr};
use std::sync::Arc;
use swap_bob::{Behaviour, DisabledProtocols, EventLoop};
use swap_p2p::protocols::rendezvous::XmrBtcNamespace;

pub(super) async fn session(
    disabled: DisabledProtocols,
    emitter: &(impl Emitter + swap_bob::EventLoopEmitter + Clone + 'static),
) -> Result<Session> {
    install_session(disabled, emitter)
}

fn install_session(
    disabled: DisabledProtocols,
    emitter: &(impl Emitter + swap_bob::EventLoopEmitter + Clone + 'static),
) -> Result<Session> {
    let wallet = crate::open_wallet::open()?;

    if let Some(running) = wallet
        .session
        .borrow()
        .as_ref()
        .filter(|running| running.disabled == disabled)
    {
        return Ok(running.session.clone());
    }

    forget_session()?;

    let started = start_event_loop(disabled, emitter)?;
    let session = started.session.clone();

    wallet.session.borrow_mut().replace(started);

    Ok(session)
}

pub(super) async fn connect(
    maker_addrs: &[MakerMultiaddr],
    disabled: DisabledProtocols,
    emitter: &(impl Emitter + swap_bob::EventLoopEmitter + Clone + 'static),
) -> Result<(Session, MakerAddress)> {
    let maker = maker_address(maker_addrs)?;
    let mut session = session(disabled, emitter).await?;

    for address in &maker.multiaddrs {
        session
            .handle
            .queue_peer_address(maker.peer_id, address.clone())
            .await
            .context("Could not record the maker's address")?;
    }

    Ok((session, maker))
}

pub(super) fn maker_address(maker_addrs: &[MakerMultiaddr]) -> Result<MakerAddress> {
    MakerAddress::from_multiaddrs(
        maker_addrs
            .iter()
            .map(|address| address.as_multiaddr().clone()),
    )
}

fn start_event_loop(
    disabled: DisabledProtocols,
    emitter: &(impl Emitter + swap_bob::EventLoopEmitter + Clone + 'static),
) -> Result<EngineSession> {
    let env_config = env_config()?;
    let bitcoin = open_wallet::bitcoin()?;
    let enable_apollo = open_wallet::apollo_enabled()?;
    let wallet = moksha_bitcoin_wallet::handle(
        bitcoin.clone(),
        enable_apollo,
        &env_config,
        emitter.clone(),
    )?;

    let taker = super::admission::admission_keys()?;
    let (transport, relay) = transport::build(&taker, emitter.clone())?;
    let identity = taker.identity;

    let behaviour = Behaviour::new(
        env_config,
        wallet.clone(),
        identity.clone(),
        relay,
        XmrBtcNamespace::from_is_testnet(env_config.bitcoin_network != bitcoin::Network::Bitcoin),
        Vec::new(),
        env!("CARGO_PKG_VERSION"),
    );

    let swarm = swap_bob::swarm::new(identity, transport, behaviour);

    let db = Arc::new(crate::storage::swap_database()?);
    let (mut event_loop, handle) =
        EventLoop::new(swarm, db.clone(), Arc::new(emitter.clone()), disabled)
            .context("Could not start the event loop")?;

    let shutdown = event_loop
        .shutdown_signal()
        .context("Could not take the event loop's shutdown signal")?;

    wasm_bindgen_futures::spawn_local(async move {
        tracing::debug!(target: "moksha_engine", "Event loop task started");
        event_loop.run().await;
        tracing::debug!(target: "moksha_engine", "Event loop task stopped");
    });

    Ok(EngineSession {
        session: Session {
            db,
            wallet,
            bitcoin,
            enable_apollo,
            handle,
            env_config,
        },
        disabled,
        shutdown,
    })
}
