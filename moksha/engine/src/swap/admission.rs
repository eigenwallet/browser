use crate::channel::peer_connections::{peer_connection_receiver, PeerConnection};
use crate::open_wallet;
use anyhow::{Context, Result};
use futures::{FutureExt, StreamExt};
use moksha_p2p::transport::{self, MakerAddress};
use moksha_protocol::Emitter;
use std::time::Duration;
use swap_bob::EventLoopHandle;

const MAKER_ADMISSION_NETWORK_DEADLINE: Duration = Duration::from_secs(60);

pub(super) fn admission_keys() -> Result<transport::AdmissionKeys> {
    Ok(transport::AdmissionKeys {
        identity: open_wallet::identity()?,
        funds_updates: open_wallet::bitcoin()?.funds_updates(),
        prove: |peer, request| {
            anyhow::ensure!(
                open_wallet::identity()?.public().to_peer_id() == peer,
                "The open wallet changed"
            );
            let wallet = open_wallet::bitcoin()?;
            wallet.prove_funds(
                request.challenge(wallet.network()?),
                request.min_sats,
                request.min_confirmations,
                request.max_inputs,
            )
        },
    })
}

enum MakerAdmission {
    Connected,
    LeaseRefused,
}

pub(super) async fn admit_maker<E>(
    handle: &mut EventLoopHandle,
    maker: &MakerAddress,
    emitter: &E,
) -> Result<()>
where
    E: Emitter,
{
    if transport::guarded_lease_scopes(&maker.multiaddrs).is_empty() {
        return Ok(());
    }

    loop {
        let refusals = transport::captcha_refusal_receivers(&maker.multiaddrs);
        transport::ensure_lease(maker, &admission_keys()?, true, emitter).await?;
        let connection = peer_connection_receiver(maker.peer_id);
        handle
            .refresh()
            .await
            .context("Could not redial the maker after CAPTCHA authorization")?;

        let admission = moksha_time::deadline::within(
            "the maker connection",
            MAKER_ADMISSION_NETWORK_DEADLINE,
            wait_for_maker_admission(connection, refusals),
        )
        .await;
        match admission {
            Ok(Ok(MakerAdmission::Connected)) => return Ok(()),
            Ok(Ok(MakerAdmission::LeaseRefused)) => continue,
            Ok(Err(error)) => return Err(error),
            Err(_) => {
                tracing::warn!(
                    target: "moksha_engine",
                    timeout_secs = MAKER_ADMISSION_NETWORK_DEADLINE.as_secs(),
                    "The maker did not connect after CAPTCHA authorization",
                );
                return Ok(());
            }
        }
    }
}

async fn wait_for_maker_admission(
    mut connection: tokio::sync::watch::Receiver<PeerConnection>,
    refusals: Vec<tokio::sync::watch::Receiver<u64>>,
) -> Result<MakerAdmission> {
    let connected = async move {
        loop {
            if connection.borrow().connected {
                return Ok(MakerAdmission::Connected);
            }
            connection
                .changed()
                .await
                .context("The maker connection status channel closed")?;
        }
    }
    .fuse();
    let mut refusals = refusals
        .into_iter()
        .map(|mut refusal| async move {
            refusal
                .changed()
                .await
                .context("The CAPTCHA lease refusal channel closed")?;
            Ok(MakerAdmission::LeaseRefused)
        })
        .collect::<futures::stream::FuturesUnordered<_>>();
    let refused = async move {
        refusals
            .next()
            .await
            .context("The maker has no guarded CAPTCHA lease scope")?
    }
    .fuse();
    futures::pin_mut!(connected, refused);

    futures::select_biased! {
        result = connected => result,
        result = refused => result,
    }
}

#[cfg(test)]
mod tests;
