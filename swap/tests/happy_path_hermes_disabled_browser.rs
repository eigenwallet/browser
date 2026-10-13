pub mod harness;

use harness::browser::{Outcome, Scenario};
use swap_bob::DisabledProtocols;

#[tokio::test]
async fn happy_path_hermes_disabled_browser() {
    harness::browser::run_swap(Scenario {
        disabled: DisabledProtocols::default(),
        maker_hermes: false,
        outcome: Outcome::Redeemed,
    })
    .await;
}
