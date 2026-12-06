#![recursion_limit = "256"]

use anyhow::{Context, Result};
use moksha_e2e::firefox::Firefox;
use moksha_e2e::steps::Tabs;
use moksha_e2e::{Run, steps};
use serde_json::json;
use std::time::Duration;
use swap_env::env;

const LOAD: Duration = Duration::from_secs(30);

const WATCH: Duration = Duration::from_secs(5);

const ADD_FRAMES: &str = "for (const [id, src] of arguments[0]) {
         const frame = document.createElement('iframe');
         frame.id = id;
         frame.src = src;
         document.body.append(frame);
     }";

const LOADED: &str = "return location.pathname === '/widget.html'
         && location.hash === ''
         && !!document.getElementById('root');";

const EMPTY: &str = "const root = document.getElementById('root');
     return !!root && root.childElementCount === 0
         && document.body.innerText.trim() === ''
         && !document.querySelector('[data-testid]');";

#[tokio::test]
async fn widget_fake_frame_refused() {
    swap_test_harness::setup_test(env::Regtest, None, None, |ctx| async move {
        let run = Run::start(
            "widget_fake_frame_refused",
            &ctx.maker_websocket_multiaddr(),
            &ctx.esplora_url(),
            &ctx.monerod_url(),
        )
        .await?;
        let (firefox, tabs) = (&run.firefox, &run.tabs);
        steps::create_wallet(firefox, tabs).await?;
        steps::wait_for_widget_form(firefox, tabs).await?;

        let widget = widget_page(firefox, tabs).await?;
        let nonce = uuid::Uuid::new_v4().simple().to_string();
        let frames = [
            ("fake-widget-nonce", format!("{widget}#{nonce}")),
            ("fake-widget-bare", widget),
        ];
        firefox.switch_to(&tabs.site).await?;
        firefox.script(ADD_FRAMES, json!([frames])).await?;

        for (id, _) in &frames {
            stays_empty(firefox, tabs, id).await?;
        }

        steps::wait_for_widget_form(firefox, tabs).await
    })
    .await;
}

async fn widget_page(firefox: &Firefox, tabs: &Tabs) -> Result<String> {
    firefox.switch_to(&tabs.wallet).await?;
    let origin = firefox.script("return location.origin;", json!([])).await?;
    let origin = origin
        .as_str()
        .context("The origin of the wallet tab is not a string")?;
    Ok(format!("{origin}/widget.html"))
}

async fn stays_empty(firefox: &Firefox, tabs: &Tabs, id: &str) -> Result<()> {
    firefox.switch_to(&tabs.site).await?;
    firefox.enter_frame(&format!("#{id}")).await?;
    firefox
        .wait_until(
            &format!("the frame {id} to load widget.html"),
            LOAD,
            LOADED,
            json!([]),
        )
        .await?;
    firefox
        .hold(&format!("The frame {id} is empty"), WATCH, EMPTY, json!([]))
        .await?;
    firefox.screenshot(id).await
}
