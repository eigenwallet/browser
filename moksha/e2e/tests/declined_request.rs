#![recursion_limit = "256"]

use anyhow::ensure;
use moksha_e2e::{Run, steps};
use std::time::Duration;
use swap_env::env;

const MAKER_PATIENCE: Duration = Duration::from_secs(15);

#[tokio::test]
async fn declined_request() {
    swap_test_harness::setup_test(env::Regtest, None, None, |mut ctx| async move {
        let run = Run::start(
            "declined_request",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        let (firefox, tabs) = (&run.firefox, &run.tabs);
        steps::create_wallet(firefox, tabs).await?;

        steps::decline_request(firefox, tabs, ctx.btc_amount()).await?;
        let shown = steps::setup_failure(firefox, &tabs.site).await?;

        ensure!(
            tokio::time::timeout(MAKER_PATIENCE, ctx.alice_next_swap())
                .await
                .is_err(),
            "Alice got a swap although the request was closed"
        );
        ctx.assert_bob_received_no_xmr().await;

        ensure!(
            shown.contains("You closed the swap in the wallet extension"),
            "The site shows {shown:?}, which does not say that the swap was closed in the wallet"
        );

        Ok(())
    })
    .await;
}
