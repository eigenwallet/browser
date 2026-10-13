pub mod harness;

use harness::browser::{Outcome, Scenario};
use swap_bob::DisabledProtocols;

#[tokio::test]
async fn denied_browser() {
    harness::browser::run_swap(Scenario {
        disabled: DisabledProtocols::default(),
        maker_hermes: true,
        outcome: Outcome::Denied,
    })
    .await;
}
