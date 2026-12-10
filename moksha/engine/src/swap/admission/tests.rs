use super::{wait_for_maker_admission, MakerAdmission};
use crate::channel::peer_connections::PeerConnection;

#[wasm_bindgen_test::wasm_bindgen_test]
async fn maker_admission_observes_a_lease_refusal() {
    let (_connection_sender, connection) = tokio::sync::watch::channel(PeerConnection::default());
    let (refusal_sender, refusal) = tokio::sync::watch::channel(0);
    refusal_sender.send_modify(|refusals| *refusals += 1);

    let admission = wait_for_maker_admission(connection, vec![refusal])
        .await
        .expect("the admission channels should remain open");

    assert!(matches!(admission, MakerAdmission::LeaseRefused));
}
