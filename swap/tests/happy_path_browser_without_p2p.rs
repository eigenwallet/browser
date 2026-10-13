pub mod harness;

use harness::browser::{Outcome, Scenario};
use swap_bob::DisabledProtocols;

#[tokio::test]
async fn happy_path_browser_without_p2p() {
    harness::browser::run_swap(Scenario {
        disabled: DisabledProtocols {
            transfer_proof: true,
            encrypted_signature: true,
        },
        maker_hermes: true,
        outcome: Outcome::Redeemed,
    })
    .await;
}
