#[cfg(target_arch = "wasm32")]
use getrandom as _;

pub mod apollo;
pub mod behaviour;
pub mod driver;
pub mod emitter;
pub mod event_loop;
pub mod hermes;
pub mod logging;
pub mod monero_wallet;
pub mod progress;
pub mod quote;
pub mod retry;
pub mod state;
pub mod swarm;
#[cfg(feature = "wormhole")]
pub mod wormhole;

pub use behaviour::{Behaviour, OutEvent};
pub use driver::{Swap, run, run_swap_until, run_until};
pub use emitter::EventLoopEmitter;
pub use event_loop::{DisabledProtocols, EventLoop, EventLoopHandle, SwapEventLoopHandle};
pub use logging::TauriLogEvent;
pub use monero_wallet::{ConfirmationListener, MoneroWallet};
pub use progress::{
    HermesProgressKind, LockBitcoinDetails, SwapProgressEmitter, TauriSwapProgressEvent,
    TauriSwapProgressEventWrapper,
};
pub use quote::QuoteWithAddress;
pub use state::has_already_processed_transfer_proof;
