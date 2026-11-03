use crate::monero_wallet::MoneroSysWallet;
use crate::protocol::bob;
use anyhow::Result;
use std::sync::Arc;
use swap_bob::apollo::ApolloManager;
use swap_machine::bob::{BobState, is_swap_complete};

pub use swap_bob::state::{has_already_processed_transfer_proof, is_run_at_most_once};

pub async fn run(swap: bob::Swap) -> Result<BobState> {
    run_until(swap, is_swap_complete).await
}

pub async fn run_until(
    swap: bob::Swap,
    is_target_state: fn(&BobState) -> bool,
) -> Result<BobState> {
    swap_bob::run_until(into_driver_swap(swap), is_target_state).await
}

pub fn into_driver_swap(swap: bob::Swap) -> swap_bob::Swap {
    swap_bob::Swap {
        state: swap.state,
        event_loop_handle: swap.event_loop_handle,
        db: swap.db,
        bitcoin_wallet: swap.bitcoin_wallet,
        monero_wallet: Arc::new(MoneroSysWallet(swap.monero_wallet)),
        env_config: swap.env_config,
        id: swap.id,
        monero_receive_pool: swap.monero_receive_pool,
        secret_keys: swap.secret_keys,
        apollo_encryption_key: swap.apollo_encryption_key,
        event_emitter: swap
            .event_emitter
            .map(|handle| Arc::new(handle) as Arc<dyn swap_bob::SwapProgressEmitter>),
        apollo: swap
            .apollo
            .map(|handle| Arc::new(handle) as Arc<dyn ApolloManager>),
    }
}
