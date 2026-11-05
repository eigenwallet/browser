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
