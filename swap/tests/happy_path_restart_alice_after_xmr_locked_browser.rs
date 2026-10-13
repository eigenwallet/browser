pub mod harness;

use harness::browser::{Outcome, Scenario};
use swap_bob::DisabledProtocols;

#[tokio::test]
async fn happy_path_restart_alice_after_xmr_locked_browser() {
    harness::browser::run_swap(Scenario {
        disabled: DisabledProtocols::default(),
        maker_hermes: true,
        outcome: Outcome::RedeemedAfterMakerRestart,
    })
    .await;
}
