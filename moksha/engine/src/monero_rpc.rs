use crate::deadline;
use anyhow::{Context, Result};
use moksha_monero_balancer::Balanced;
use monero_daemon_rpc::{HttpTransport, MoneroDaemon};
use monero_interface::InterfaceError;
use send_wrapper::SendWrapper;
use std::{future::Future, sync::LazyLock};
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use wasm_bindgen_futures::JsFuture;
use web_sys::{Request, RequestInit, Response};

pub static DEFAULT_MAINNET_NODES: LazyLock<Vec<&'static str>> = LazyLock::new(|| {
    #[derive(serde::Deserialize)]
    struct DefaultNodes {
        #[serde(borrow)]
        mainnet: Vec<&'static str>,
    }

    serde_json::from_str::<DefaultNodes>(include_str!("../../default-monero-nodes.json"))
        .expect("the compiled-in default Monero nodes must list mainnet URLs")
        .mainnet
});

const TIMEOUT: std::time::Duration = std::time::Duration::from_secs(180);

#[derive(Clone)]
pub struct FetchTransport {
    base_url: String,
}

impl FetchTransport {
    pub fn new(base_url: impl Into<String>) -> Self {
        let base_url = base_url.into();

        Self {
            base_url: base_url.trim_end_matches('/').to_string(),
        }
    }
}

impl HttpTransport for FetchTransport {
    fn post(
        &self,
        route: &str,
        body: Vec<u8>,
        response_size_limit: Option<usize>,
    ) -> impl Send + Future<Output = Result<Vec<u8>, InterfaceError>> {
        let url = format!("{}/{}", self.base_url, route.trim_start_matches('/'));

        SendWrapper::new(async move {
            deadline::within("the Monero daemon", TIMEOUT, async {
                let response = fetch(&url, body).await?;

                let status = response.status();
                if !(200..300).contains(&status) {
                    return Err(InterfaceError::InterfaceError(format!(
                        "{url} answered with HTTP {status}"
                    )));
                }

                let buffer = JsFuture::from(
                    response
                        .array_buffer()
                        .map_err(|e| InterfaceError::InterfaceError(describe(&e)))?,
                )
                .await
                .map_err(|e| InterfaceError::InterfaceError(describe(&e)))?;

                let bytes = js_sys::Uint8Array::new(&buffer).to_vec();

                if let Some(limit) = response_size_limit {
                    if bytes.len() > limit {
                        return Err(InterfaceError::InterfaceError(format!(
                            "{url} returned {} bytes, more than the {limit} byte limit",
                            bytes.len()
                        )));
                    }
                }

                Ok(bytes)
            })
            .await
            .map_err(|elapsed| InterfaceError::InterfaceError(format!("{url}: {elapsed}")))?
        })
    }
}

async fn fetch(url: &str, body: Vec<u8>) -> Result<Response, InterfaceError> {
    let options = RequestInit::new();
    options.set_method("POST");
    options.set_body(&js_sys::Uint8Array::from(body.as_slice()).into());

    let request = Request::new_with_str_and_init(url, &options)
        .map_err(|e| InterfaceError::InterfaceError(describe(&e)))?;

    let scope = js_sys::global()
        .dyn_into::<web_sys::WorkerGlobalScope>()
        .map_err(|_| {
            InterfaceError::InternalError(
                "the Monero transport is not running in a Worker".to_owned(),
            )
        })?;

    let response = JsFuture::from(scope.fetch_with_request(&request))
        .await
        .map_err(|e| InterfaceError::InterfaceError(describe(&e)))?;

    response
        .dyn_into::<Response>()
        .map_err(|_| InterfaceError::InterfaceError("fetch returned a non-Response".into()))
}

fn describe(error: &JsValue) -> String {
    error
        .as_string()
        .or_else(|| {
            error
                .dyn_ref::<js_sys::Error>()
                .map(|e| String::from(e.message()))
        })
        .unwrap_or_else(|| format!("{error:?}"))
}

pub async fn connect(nodes: &[String]) -> Result<MoneroDaemon<Balanced<FetchTransport>>> {
    if nodes.is_empty() {
        anyhow::bail!("No Monero daemon URLs were configured");
    }

    let transport =
        Balanced::from_urls(nodes.iter().cloned(), |url: &str| FetchTransport::new(url))
            .map_err(|error| anyhow::anyhow!("{error}"))?
            .with_deadline(TIMEOUT);

    MoneroDaemon::new(transport)
        .await
        .with_context(|| format!("none of {} is a usable Monero daemon", nodes.join(", ")))
}

#[cfg(test)]
mod browser_tests {
    use super::*;

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires the browser fixture and a dedicated Chrome worker"]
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
}
