pub mod harness;

use harness::browser::{Outcome, Scenario};
use swap_bob::DisabledProtocols;

#[tokio::test]
async fn concurrent_browser_swaps() {
    harness::browser::run_swap(Scenario {
        disabled: DisabledProtocols::default(),
        maker_hermes: true,
        outcome: Outcome::Concurrent,
    })
    .await;
}
