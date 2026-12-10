use futures_timer::Delay;
use js_sys::{Array, Date, Reflect};
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use swap_bob::logging::LogWriter;
use tokio::sync::Notify;
use tracing::{Level, Subscriber};
use tracing_subscriber::filter::Targets;
use tracing_subscriber::fmt;
use tracing_subscriber::fmt::format::Writer;
use tracing_subscriber::fmt::time::FormatTime;
use tracing_subscriber::registry::LookupSpan;
use tracing_subscriber::Layer;
use wasm_bindgen::prelude::wasm_bindgen;
use wasm_bindgen::JsValue;

const MAX_PENDING_LINES: usize = 10_000;

const FLUSH_INTERVAL: Duration = Duration::from_secs(1);

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(catch, js_name = mokshaAppendLogs)]
    async fn append_logs_bridge(lines: Array) -> Result<(), JsValue>;

    #[wasm_bindgen(js_name = mokshaAppendLogsSync)]
    fn append_logs_sync_bridge(lines: Array);
}

fn require_log_bridge() -> anyhow::Result<()> {
    let global = js_sys::global();
    for name in ["mokshaAppendLogs", "mokshaAppendLogsSync"] {
        let bridge = Reflect::get(&global, &name.into())
            .map_err(|error| anyhow::anyhow!("Could not inspect {name}: {error:?}"))?;
        anyhow::ensure!(
            bridge.is_function(),
            "The engine requires the append-only log bridge ({name})"
        );
    }
    Ok(())
}

pub(crate) struct LogBuffer {
    pending: VecDeque<String>,
    max_lines: usize,
}

impl LogBuffer {
    pub(crate) fn new(max_lines: usize) -> Self {
        Self {
            pending: VecDeque::new(),
            max_lines,
        }
    }

    pub(crate) fn push_text(&mut self, text: &str) -> bool {
        let mut added = false;
        for line in text.lines() {
            if line.is_empty() {
                continue;
            }
            if self.pending.len() >= self.max_lines {
                self.pending.pop_front();
            }
            self.pending.push_back(line.to_owned());
            added = true;
        }
        added
    }

    pub(crate) fn drain(&mut self) -> Vec<String> {
        self.pending.drain(..).collect()
    }
}

fn to_js_array(batch: Vec<String>) -> Array {
    let js_lines = Array::new_with_length(batch.len() as u32);
    for (index, line) in batch.into_iter().enumerate() {
        js_lines.set(index as u32, JsValue::from_str(&line));
    }
    js_lines
}

fn log_filter() -> Targets {
    Targets::new()
        .with_target("swap_bob", Level::TRACE)
        .with_target("swap_p2p::protocols::swap_setup", Level::TRACE)
        .with_target("swap_p2p", Level::DEBUG)
        .with_target("swap_core", Level::DEBUG)
        .with_target("swap_machine", Level::DEBUG)
        .with_target("moksha_engine", Level::DEBUG)
        .with_target("moksha_bitcoin_wallet", Level::DEBUG)
        .with_target("moksha_p2p", Level::DEBUG)
        .with_target("moksha_store", Level::DEBUG)
        .with_target("moksha_swap_db", Level::DEBUG)
        .with_target("moksha_sync", Level::DEBUG)
        .with_target("moksha_esplora_balancer", Level::DEBUG)
        .with_target("moksha_monero_balancer", Level::DEBUG)
        .with_target("monero_wallet_ng", Level::TRACE)
        .with_target("bitcoin_wallet", Level::TRACE)
        .with_target("libp2p", Level::WARN)
        .with_default(Level::INFO)
}

pub(crate) fn swap_span(swap_id: impl std::fmt::Display) -> tracing::Span {
    tracing::info_span!("swap", %swap_id)
}

fn layer_with_sink<F, S>(sink: F) -> impl Layer<S>
where
    F: Fn(swap_bob::logging::TauriLogEvent) + Clone + Send + Sync + 'static,
    S: Subscriber + for<'a> LookupSpan<'a>,
{
    fmt::layer()
        .with_writer(LogWriter::new(sink))
        .with_ansi(false)
        .with_timer(BrowserTime)
        .with_target(true)
        .with_file(true)
        .with_line_number(true)
        .json()
        .with_filter(log_filter())
}

pub fn install_batched() -> anyhow::Result<()> {
    use tracing_subscriber::layer::SubscriberExt;
    use tracing_subscriber::util::SubscriberInitExt;

    require_log_bridge()?;

    let buffer = Arc::new(Mutex::new(LogBuffer::new(MAX_PENDING_LINES)));
    let notify = Arc::new(Notify::new());

    let panic_buffer = Arc::clone(&buffer);
    let previous_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if let Ok(mut guard) = panic_buffer.try_lock() {
            let batch = guard.drain();
            if !batch.is_empty() {
                append_logs_sync_bridge(to_js_array(batch));
            }
        }
        previous_hook(info);
    }));

    let writer_buffer = Arc::clone(&buffer);
    let writer_notify = Arc::clone(&notify);
    let layer = layer_with_sink(move |event| {
        let added = writer_buffer
            .lock()
            .expect("log buffer mutex is never poisoned on wasm")
            .push_text(&event.buffer);
        if added {
            writer_notify.notify_one();
        }
    });

    tracing_subscriber::registry().with(layer).try_init()?;

    wasm_bindgen_futures::spawn_local(async move {
        loop {
            notify.notified().await;
            Delay::new(FLUSH_INTERVAL).await;

            let batch = buffer
                .lock()
                .expect("log buffer mutex is never poisoned on wasm")
                .drain();
            if batch.is_empty() {
                continue;
            }

            if let Err(error) = append_logs_bridge(to_js_array(batch)).await {
                web_sys::console::error_1(&JsValue::from_str(&format!(
                    "Failed to flush engine logs: {error:?}"
                )));
            }
        }
    });

    tracing::info!("log bridge installed; Rust logs will appear here");

    Ok(())
}

#[cfg(test)]
pub fn install<E>(emitter: E) -> anyhow::Result<()>
where
    E: moksha_protocol::Emitter + Clone + Send + Sync + 'static,
{
    use tracing_subscriber::layer::SubscriberExt;
    use tracing_subscriber::util::SubscriberInitExt;

    tracing_subscriber::registry()
        .with(layer_with_sink(move |event| {
            emitter.emit(moksha_protocol::EngineEvent::CliLog(event))
        }))
        .try_init()?;

    tracing::info!("log bridge installed; Rust logs will appear here");

    Ok(())
}

struct BrowserTime;

impl FormatTime for BrowserTime {
    fn format_time(&self, writer: &mut Writer<'_>) -> std::fmt::Result {
        write!(writer, "{}", String::from(Date::new_0().to_iso_string()))
    }
}

#[cfg(test)]
mod tests;
