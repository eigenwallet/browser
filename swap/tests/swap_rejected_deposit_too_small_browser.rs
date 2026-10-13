pub mod harness;

use harness::browser::{Outcome, Scenario};
use swap_bob::DisabledProtocols;

#[tokio::test]
async fn swap_rejected_deposit_too_small_browser() {
    harness::browser::run_swap(Scenario {
        disabled: DisabledProtocols::default(),
        maker_hermes: true,
        outcome: Outcome::Rejected,
    })
    .await;
}
