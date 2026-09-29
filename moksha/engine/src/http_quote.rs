use anyhow::{Context, Result, anyhow, ensure};
use libp2p::PeerId;
use serde::Deserialize;
use std::time::Duration;
use swap_p2p::protocols::quote::BidQuote;
use url::Url;
use wasm_bindgen::JsCast;
use wasm_bindgen_futures::JsFuture;

const REQUEST_DEADLINE: Duration = Duration::from_secs(30);

#[derive(Deserialize)]
struct HttpQuote {
    peer_id: String,
    quote: BidQuote,
}

pub(crate) async fn fetch(url: &Url, maker: PeerId) -> Result<BidQuote> {
    let body = crate::deadline::within("the HTTP quote request", REQUEST_DEADLINE, get_text(url))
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
    let request = web_sys::Request::new_with_str(url.as_str())
        .map_err(|error| anyhow!("Could not build the request: {error:?}"))?;
    let scope = js_sys::global()
        .dyn_into::<web_sys::WorkerGlobalScope>()
        .map_err(|_| anyhow!("The engine is not running in a Worker"))?;
    let response: web_sys::Response = JsFuture::from(scope.fetch_with_request(&request))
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
mod tests {
    use super::*;

    const MAKER: &str = "12D3KooWGxRNSCR5bfpoBARLJJRqpqzYeFZdrP8mmrsEZwEQy4nV";
    const BODY: &str = r#"{"peer_id":"12D3KooWGxRNSCR5bfpoBARLJJRqpqzYeFZdrP8mmrsEZwEQy4nV","quote":{"price":658958,"min_quantity":6000000,"max_quantity":400000000,"refund_policy":{"type":"PartialRefund","content":{"anti_spam_deposit_ratio":0.02}}}}"#;

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn parses_the_maker_endpoint_response() {
        let quote = parse(BODY, MAKER.parse().unwrap()).expect("the response should parse");
        assert_eq!(quote.price.to_sat(), 658_958);
        assert_eq!(quote.min_quantity.to_sat(), 6_000_000);
        assert_eq!(quote.max_quantity.to_sat(), 400_000_000);
        assert!(quote.reserve_proof.is_none());
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn refuses_a_quote_from_another_peer() {
        let other: PeerId = "12D3KooWGAWDhDe68B89EScNMAR8XNzVSt8uMMWn8pwse6T2U68K"
            .parse()
            .unwrap();
        let error = parse(BODY, other).expect_err("another peer's quote should be refused");
        assert!(
            format!("{error:#}").contains("not from the selected maker"),
            "unexpected error: {error:#}"
        );
    }
}
