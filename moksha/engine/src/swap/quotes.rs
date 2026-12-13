use super::session::maker_address;
use super::{StartSwapError, LATEST_QUOTES};
use anyhow::{bail, Result};
use futures::channel::oneshot;
use futures::FutureExt;
use moksha_protocol::{Emitter, EngineEvent, MakerMultiaddr};
use swap_p2p::protocols::quote::BidQuote;

pub(super) fn poll_http_quotes<E: Emitter + 'static>(
    url: url::Url,
    maker: libp2p::PeerId,
    emitter: E,
) -> oneshot::Sender<()> {
    let (stop, mut stopped) = oneshot::channel();
    wasm_bindgen_futures::spawn_local(async move {
        let mut failures = 0_u64;
        loop {
            let fetched = {
                let fetch = moksha_p2p::http_quote::fetch(&url, maker).fuse();
                futures::pin_mut!(fetch);
                futures::select_biased! {
                    _ = (&mut stopped).fuse() => return,
                    fetched = fetch => fetched,
                }
            };
            match fetched {
                Ok(quote) => {
                    if failures > 0 {
                        tracing::info!(target: "moksha_engine", failures, "Maker HTTP quotes recovered");
                        failures = 0;
                    }
                    LATEST_QUOTES.with(|quotes| quotes.borrow_mut().insert(maker, quote.clone()));
                    emitter.emit(EngineEvent::MakerQuote {
                        peer_id: maker.to_string(),
                        quote,
                    });
                }
                Err(_) => {
                    failures += 1;
                    if failures == 1 {
                        tracing::warn!(target: "moksha_engine", "Maker HTTP quote failed, retrying");
                    }
                }
            }

            let sleep = swap_p2p::timer::sleep(swap_p2p::defaults::QUOTE_INTERVAL).fuse();
            futures::pin_mut!(sleep);
            futures::select_biased! {
                _ = (&mut stopped).fuse() => return,
                () = sleep => {}
            }
        }
    });
    stop
}

pub(super) fn emit_cached_quotes<E: Emitter>(
    quotes: &tokio::sync::watch::Receiver<Vec<swap_bob::QuoteWithAddress>>,
    selected_peer: libp2p::PeerId,
    emitter: &E,
) -> bool {
    let quotes: Vec<_> = quotes
        .borrow()
        .iter()
        .map(|quote| (quote.peer_id, quote.quote.clone()))
        .collect();
    let contains_selected = quotes
        .iter()
        .any(|(peer_id, _quote)| *peer_id == selected_peer);

    for (peer_id, quote) in quotes {
        LATEST_QUOTES.with(|quotes| quotes.borrow_mut().insert(peer_id, quote.clone()));
        emitter.emit(EngineEvent::MakerQuote {
            peer_id: peer_id.to_string(),
            quote,
        });
    }

    contains_selected
}

pub(super) fn emit_retained_quote<E: Emitter>(peer_id: libp2p::PeerId, emitter: &E) {
    let quote = LATEST_QUOTES.with(|quotes| quotes.borrow().get(&peer_id).cloned());
    let Some(quote) = quote else {
        return;
    };

    emitter.emit(EngineEvent::MakerQuote {
        peer_id: peer_id.to_string(),
        quote,
    });
}

pub(super) fn subscribed_quote(maker_addrs: &[MakerMultiaddr]) -> Result<BidQuote> {
    let maker = maker_address(maker_addrs)?;

    let subscribed = crate::open_wallet::with_open(|open| {
        open.maker
            .borrow()
            .as_ref()
            .is_some_and(|subscription| subscription.peer_id == maker.peer_id)
    })?;
    if !subscribed {
        bail!(StartSwapError::MakerNotSubscribed);
    }

    LATEST_QUOTES
        .with(|quotes| quotes.borrow().get(&maker.peer_id).cloned())
        .ok_or(StartSwapError::MakerNotQuoted)
        .map_err(anyhow::Error::from)
}
