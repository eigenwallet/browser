use js_sys::Date;
use moksha_protocol::{Emitter, EngineEvent};
use swap_bob::logging::LogWriter;
use tracing::{Level, Subscriber};
use tracing_subscriber::filter::Targets;
use tracing_subscriber::fmt;
use tracing_subscriber::fmt::format::Writer;
use tracing_subscriber::fmt::time::FormatTime;
use tracing_subscriber::registry::LookupSpan;
use tracing_subscriber::Layer;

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

fn layer<E, S>(emitter: E) -> impl Layer<S>
where
    E: Emitter + Clone + Send + Sync + 'static,
    S: Subscriber + for<'a> LookupSpan<'a>,
{
    fmt::layer()
        .with_writer(LogWriter::new(move |event| {
            emitter.emit(EngineEvent::CliLog(event))
        }))
        .with_ansi(false)
        .with_timer(BrowserTime)
        .with_target(true)
        .with_file(true)
        .with_line_number(true)
        .json()
        .with_filter(log_filter())
}

pub fn install<E>(emitter: E) -> anyhow::Result<()>
where
    E: Emitter + Clone + Send + Sync + 'static,
{
    use tracing_subscriber::layer::SubscriberExt;
    use tracing_subscriber::util::SubscriberInitExt;

    tracing_subscriber::registry()
        .with(layer(emitter))
        .try_init()?;

    tracing::info!(
        target: "moksha_engine",
        "log bridge installed; Rust logs will appear here"
    );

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
