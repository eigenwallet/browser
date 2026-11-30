use anyhow::{anyhow, ensure, Context, Result};
use libp2p::PeerId;
use serde::Deserialize;
use std::time::Duration;
use swap_p2p::protocols::quote::BidQuote;
use url::Url;
use wasm_bindgen::JsCast;
use wasm_bindgen_futures::JsFuture;
use web_sys::{Request, Response, WorkerGlobalScope};

const REQUEST_DEADLINE: Duration = Duration::from_secs(30);

#[derive(Deserialize)]
struct HttpQuote {
    peer_id: String,
    quote: BidQuote,
}

pub async fn fetch(url: &Url, maker: PeerId) -> Result<BidQuote> {
    let body =
        moksha_time::deadline::within("the HTTP quote request", REQUEST_DEADLINE, get_text(url))
            .await
            .map_err(|elapsed| anyhow!("{url}: {elapsed}"))??;
    parse(&body, maker).with_context(|| format!("{url} did not return a usable quote"))
}

fn parse(body: &str, maker: PeerId) -> Result<BidQuote> {
    let response: HttpQuote = serde_json::from_str(body).context("The quote is not valid JSON")?;
    let peer_id: PeerId = response
        .peer_id
        .parse()
        .context("The quote names an invalid peer id")?;
    ensure!(
        peer_id == maker,
        "The quote is from {peer_id}, not from the selected maker {maker}"
    );
    Ok(response.quote)
}

async fn get_text(url: &Url) -> Result<String> {
    let request = Request::new_with_str(url.as_str())
        .map_err(|error| anyhow!("Could not build the request: {error:?}"))?;
    let scope = js_sys::global()
        .dyn_into::<WorkerGlobalScope>()
        .map_err(|_| anyhow!("The engine is not running in a Worker"))?;
    let response: Response = JsFuture::from(scope.fetch_with_request(&request))
        .await
        .map_err(|error| anyhow!("Could not reach {url}: {error:?}"))?
        .dyn_into()
        .map_err(|_| anyhow!("{url} did not return an HTTP response"))?;
    ensure!(
        response.ok(),
        "{url} answered with HTTP {}",
        response.status()
    );
    let text = response
        .text()
        .map_err(|error| anyhow!("Could not read the response from {url}: {error:?}"))?;
    JsFuture::from(text)
        .await
        .map_err(|error| anyhow!("Could not read the response from {url}: {error:?}"))?
        .as_string()
        .with_context(|| format!("{url} did not return text"))
}

#[cfg(test)]
mod tests;
