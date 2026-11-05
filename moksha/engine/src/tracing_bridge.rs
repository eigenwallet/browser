use crate::channel::{Emitter, EngineEvent};
use swap_bob::logging::LogWriter;
use tracing::Level;
use tracing_subscriber::filter::Targets;
use tracing_subscriber::fmt;
use tracing_subscriber::fmt::format::Writer;
use tracing_subscriber::fmt::time::FormatTime;
use tracing_subscriber::prelude::*;

fn log_filter() -> Targets {
    Targets::new()
        .with_target("swap_bob", Level::TRACE)
        .with_target("swap_p2p::protocols::swap_setup", Level::TRACE)
        .with_target("swap_p2p", Level::DEBUG)
        .with_target("swap_core", Level::DEBUG)
        .with_target("swap_machine", Level::DEBUG)
        .with_target("moksha_engine", Level::DEBUG)
        .with_target("monero_wallet_ng", Level::TRACE)
        .with_target("bitcoin_wallet", Level::TRACE)
        .with_target("libp2p", Level::WARN)
        .with_default(Level::INFO)
}

pub fn install<E>(emitter: E) -> anyhow::Result<()>
where
    E: Emitter + Clone + Send + Sync + 'static,
{
    let filter = log_filter();

    let layer = fmt::layer()
        .with_writer(LogWriter::new(move |event| {
            emitter.emit(EngineEvent::CliLog(event))
        }))
        .with_ansi(false)
        .with_timer(BrowserTime)
        .with_target(true)
        .with_file(true)
        .with_line_number(true)
        .json()
        .with_filter(filter);

    tracing_subscriber::registry().with(layer).try_init()?;

    tracing::info!(
        target: "moksha_engine",
        "log bridge installed; Rust logs will appear here"
    );

    Ok(())
}

struct BrowserTime;

impl FormatTime for BrowserTime {
    fn format_time(&self, writer: &mut Writer<'_>) -> std::fmt::Result {
        write!(
            writer,
            "{}",
            String::from(js_sys::Date::new_0().to_iso_string())
        )
    }
}

#[cfg(test)]
mod tests;
