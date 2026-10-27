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
mod tests {
    use super::log_filter;
    use tracing::Level;

    fn enabled(target: &str, level: Level) -> bool {
        log_filter().would_enable(target, &level)
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn wallet_logs_reach_the_page_at_trace() {
        assert!(enabled("monero_wallet_ng", Level::TRACE));
        assert!(enabled("monero_wallet_ng", Level::WARN));
        assert!(enabled("bitcoin_wallet::wallet", Level::TRACE));
        assert!(enabled("bitcoin_wallet", Level::DEBUG));
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn the_noisy_targets_are_still_quiet() {
        assert!(!enabled("libp2p_swarm", Level::DEBUG));
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn swap_setup_logs_reach_the_page_at_trace() {
        assert!(enabled("swap_bob::event_loop", Level::TRACE));
        assert!(enabled("swap_p2p::protocols::swap_setup::bob", Level::TRACE));
        assert!(!enabled("swap_p2p::protocols::redial", Level::TRACE));
        assert!(enabled("swap_core::bitcoin::lock", Level::DEBUG));
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn the_swap_crates_still_report_at_debug() {
        for target in ["swap_bob", "swap_p2p", "swap_machine", "moksha_engine"] {
            assert!(enabled(target, Level::DEBUG), "{target} lost its DEBUG");
        }
    }
}
