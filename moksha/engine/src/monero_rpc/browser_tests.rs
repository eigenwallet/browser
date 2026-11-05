use super::*;

#[wasm_bindgen_test::wasm_bindgen_test]
async fn rpc_preserves_json_and_binary_bodies_without_preflight() {
    let transport = FetchTransport::new("http://127.0.0.1:57346");
    for (route, body) in [
        (
            "simple-cors-echo/json_rpc",
            br#"{"jsonrpc":"2.0","method":"get_info"}"#.to_vec(),
        ),
        (
            "simple-cors-echo/get_o_indexes.bin",
            vec![0, 1, 17, 127, 128, 255],
        ),
    ] {
        let response = transport
            .post(route, body.clone(), Some(1024))
            .await
            .unwrap();
        let received: Vec<u8> = serde_json::from_slice(&response).unwrap();
        assert_eq!(
            received, body,
            "the server must receive the exact RPC bytes"
        );
    }
}
