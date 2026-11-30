use super::{BlobId, ServerId};
use futures::{future::LocalBoxFuture, FutureExt};
use moksha_protocol::SyncServerFailureReason;
use std::time::Duration;
use wasm_bindgen::{JsCast, JsValue};
use wasm_bindgen_futures::JsFuture;

const REQUEST_DEADLINE: Duration = Duration::from_secs(15);

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) enum NetworkRequest {
    List {
        server_id: ServerId,
        url: String,
    },
    Upload {
        server_id: ServerId,
        blob_id: BlobId,
        url: String,
        body: Vec<u8>,
    },
    Download {
        server_id: ServerId,
        blob_id: BlobId,
        url: String,
    },
}

impl NetworkRequest {
    #[cfg(test)]
    pub(super) fn server_id(&self) -> ServerId {
        match self {
            Self::List { server_id, .. }
            | Self::Upload { server_id, .. }
            | Self::Download { server_id, .. } => *server_id,
        }
    }

    pub(super) fn description(&self) -> &'static str {
        match self {
            Self::List { .. } => "list synchronized wallet changes",
            Self::Upload { .. } => "upload a synchronized wallet change",
            Self::Download { .. } => "download a synchronized wallet change",
        }
    }
}

pub(super) enum NetworkOutput {
    List(String),
    Upload,
    Download(Vec<u8>),
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct TransportFailure {
    pub(super) reason: SyncServerFailureReason,
    pub(super) message: String,
}

impl TransportFailure {
    pub(super) fn new(reason: SyncServerFailureReason, message: impl Into<String>) -> Self {
        Self {
            reason,
            message: message.into(),
        }
    }

    pub(super) fn is_transient(&self) -> bool {
        match &self.reason {
            SyncServerFailureReason::Timeout | SyncServerFailureReason::Network => true,
            SyncServerFailureReason::Http { status } => {
                *status == 408 || *status == 429 || (500..=599).contains(status)
            }
            SyncServerFailureReason::InvalidResponse
            | SyncServerFailureReason::InvalidInventory
            | SyncServerFailureReason::Integrity
            | SyncServerFailureReason::InconsistentSize
            | SyncServerFailureReason::ListedBlobMissing => false,
        }
    }
}

impl std::fmt::Display for TransportFailure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for TransportFailure {}

pub(super) trait SyncTransport: Clone + 'static {
    fn execute(
        &self,
        request: NetworkRequest,
    ) -> LocalBoxFuture<'static, std::result::Result<NetworkOutput, TransportFailure>>;
}

#[derive(Clone, Copy)]
pub(super) struct FetchTransport;

impl SyncTransport for FetchTransport {
    fn execute(
        &self,
        request: NetworkRequest,
    ) -> LocalBoxFuture<'static, std::result::Result<NetworkOutput, TransportFailure>> {
        async move {
            match request {
                NetworkRequest::List { url, .. } => get_text(&url).await.map(NetworkOutput::List),
                NetworkRequest::Upload { url, body, .. } => post_bytes(&url, &body)
                    .await
                    .map(|()| NetworkOutput::Upload),
                NetworkRequest::Download { url, .. } => {
                    get_bytes(&url).await.map(NetworkOutput::Download)
                }
            }
        }
        .boxed_local()
    }
}

async fn post_bytes(url: &str, body: &[u8]) -> std::result::Result<(), TransportFailure> {
    let options = web_sys::RequestInit::new();
    options.set_method("POST");
    let body = js_sys::Uint8Array::from(body);
    options.set_body(&body);
    let request = web_sys::Request::new_with_str_and_init(url, &options).map_err(|error| {
        TransportFailure::new(
            SyncServerFailureReason::InvalidResponse,
            format!("{error:?}"),
        )
    })?;
    fetch(request).await?;
    Ok(())
}

async fn get_text(url: &str) -> std::result::Result<String, TransportFailure> {
    let request = web_sys::Request::new_with_str(url).map_err(|error| {
        TransportFailure::new(
            SyncServerFailureReason::InvalidResponse,
            format!("{error:?}"),
        )
    })?;
    let response = fetch(request).await?;
    let text = response.text().map_err(|error| {
        TransportFailure::new(
            SyncServerFailureReason::InvalidResponse,
            format!("{error:?}"),
        )
    })?;
    let text = JsFuture::from(text).await.map_err(|error| {
        TransportFailure::new(
            SyncServerFailureReason::Network,
            format!("Could not read the response body from {url}: {error:?}"),
        )
    })?;
    text.as_string().ok_or_else(|| {
        TransportFailure::new(
            SyncServerFailureReason::InvalidResponse,
            format!("{url} did not return text"),
        )
    })
}

async fn get_bytes(url: &str) -> std::result::Result<Vec<u8>, TransportFailure> {
    let request = web_sys::Request::new_with_str(url).map_err(|error| {
        TransportFailure::new(
            SyncServerFailureReason::InvalidResponse,
            format!("{error:?}"),
        )
    })?;
    let response = fetch(request).await?;
    let buffer = response.array_buffer().map_err(|error| {
        TransportFailure::new(
            SyncServerFailureReason::InvalidResponse,
            format!("{error:?}"),
        )
    })?;
    let buffer = JsFuture::from(buffer).await.map_err(|error| {
        TransportFailure::new(
            SyncServerFailureReason::Network,
            format!("Could not read the response body from {url}: {error:?}"),
        )
    })?;
    Ok(js_sys::Uint8Array::new(&buffer).to_vec())
}

async fn fetch(
    request: web_sys::Request,
) -> std::result::Result<web_sys::Response, TransportFailure> {
    let url = request.url();
    let response =
        moksha_time::deadline::within("the sync server request", REQUEST_DEADLINE, async {
            let scope = js_sys::global()
                .dyn_into::<web_sys::WorkerGlobalScope>()
                .map_err(|_| anyhow::anyhow!("The engine is not running in a Worker"))?;
            JsFuture::from(scope.fetch_with_request(&request))
                .await
                .map_err(js_error)?
                .dyn_into::<web_sys::Response>()
                .map_err(|_| anyhow::anyhow!("{url} did not return an HTTP response"))
        })
        .await
        .map_err(|error| {
            TransportFailure::new(SyncServerFailureReason::Timeout, error.to_string())
        })?
        .map_err(|error| {
            TransportFailure::new(
                SyncServerFailureReason::Network,
                format!("Could not reach {url}: {error:#}"),
            )
        })?;
    if !response.ok() {
        return Err(TransportFailure::new(
            SyncServerFailureReason::Http {
                status: response.status(),
            },
            format!("{url} answered with HTTP {}", response.status()),
        ));
    }
    Ok(response)
}

fn js_error(error: JsValue) -> anyhow::Error {
    anyhow::anyhow!("{error:?}")
}

#[cfg(test)]
mod tests;
