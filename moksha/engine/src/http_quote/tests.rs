use super::*;

const MAKER: &str = "12D3KooWGxRNSCR5bfpoBARLJJRqpqzYeFZdrP8mmrsEZwEQy4nV";
const BODY: &str = r#"{"peer_id":"12D3KooWGxRNSCR5bfpoBARLJJRqpqzYeFZdrP8mmrsEZwEQy4nV","quote":{"price":658958,"min_quantity":6000000,"max_quantity":400000000,"refund_policy":{"type":"PartialRefund","content":{"anti_spam_deposit_ratio":0.02}}}}"#;

#[wasm_bindgen_test::wasm_bindgen_test]
fn the_maker_endpoint_response_parses_only_for_the_selected_maker() {
    type Expected = std::result::Result<(u64, u64, u64), &'static str>;
    let cases: [(&str, Expected); 2] = [
        (MAKER, Ok((658_958, 6_000_000, 400_000_000))),
        (
            "12D3KooWGAWDhDe68B89EScNMAR8XNzVSt8uMMWn8pwse6T2U68K",
            Err("not from the selected maker"),
        ),
    ];
    for (selected, expected) in cases {
        let result = parse(BODY, selected.parse().unwrap());
        match expected {
            Ok((price, min, max)) => {
                let quote = result.expect("the response should parse");
                assert_eq!(quote.price.to_sat(), price);
                assert_eq!(quote.min_quantity.to_sat(), min);
                assert_eq!(quote.max_quantity.to_sat(), max);
                assert!(quote.reserve_proof.is_none());
            }
            Err(text) => {
                let error = result.expect_err("another peer's quote should be refused");
                assert!(
                    format!("{error:#}").contains(text),
                    "unexpected error: {error:#}"
                );
            }
        }
    }
}
