//!

use anyhow::Result;
use bitcoin_wallet::BitcoinWallet;
use std::sync::Arc;
use std::time::Duration;

use swap_machine::bob::SwapSecretKeys;
use uuid::Uuid;

pub use manager::{ApolloManagerConfig, ApolloManagerHandle, spawn_apollo_manager};
pub use swap_bob::apollo::*;

use crate::cli::api::tauri_bindings::{TauriEmitter, TauriHandle};
use crate::protocol::Database;
use crate::seed::Seed;

mod manager;

/// Time between two recovery runs after the first one at startup.
/// A new Apollo transaction can appear in the wallet at any time, for example from another device.
const RECOVERY_INTERVAL: Duration = APOLLO_RECOVERY_INTERVAL;

impl ApolloKeys for Seed {
    fn apollo_encryption_key(&self) -> ApolloEncryptionKey {
        self.derive_apollo_encryption_key()
    }

    fn swap_secret_keys(&self, swap_id: Uuid) -> SwapSecretKeys {
        self.derive_swap_secret_keys(swap_id)
    }
}

/// The task only inserts recovered swaps into the database and then wakes the Apollo manager.
/// It stops when the Apollo manager is shut down.
/// Only the GUI uses this task.
///
/// Swaps that are in the database already are skipped by a cheap lookup.
pub fn spawn_apollo_recovery(
    bitcoin_wallet: Arc<dyn BitcoinWallet>,
    seed: Seed,
    db: Arc<dyn Database + Send + Sync>,
    tauri_handle: Option<TauriHandle>,
    apollo: ApolloManagerHandle,
) {
    let shutdown = apollo.shutdown_token();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(RECOVERY_INTERVAL);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            // The first tick completes at once, so the first run happens at startup
            tokio::select! {
                _ = shutdown.cancelled() => return,
                _ = interval.tick() => {}
            }
            // Candidates retry forever, so a run can last longer than the interval.
            // A dropped run is safe because every step is idempotent. Each swap is inserted
            // in one conditional transaction and the manager wake only reads the database.
            let run = tokio::time::timeout(
                RECOVERY_INTERVAL,
                recover_after_sync(
                    bitcoin_wallet.clone(),
                    &seed,
                    db.clone(),
                    tauri_handle.clone(),
                    &apollo,
                ),
            );
            tokio::select! {
                _ = shutdown.cancelled() => return,
                result = run => {
                    if result.is_err() {
                        tracing::warn!("Apollo recovery is still retrying some candidates, starting a new scan");
                    }
                }
            }
        }
    });
}

pub async fn recover_after_sync(
    bitcoin_wallet: Arc<dyn BitcoinWallet>,
    seed: &Seed,
    db: Arc<dyn Database + Send + Sync>,
    tauri_handle: Option<TauriHandle>,
    apollo: &ApolloManagerHandle,
) {
    // Show and publish each recovered swap at once. A candidate that never resolves must not hold them back.
    let on_recovered = |swap_id| {
        tauri_handle.emit_swap_state_change_event(swap_id);
        apollo.wake();
    };

    swap_bob::apollo::recover_after_sync(bitcoin_wallet.as_ref(), seed, db.as_ref(), on_recovered)
        .await
}

pub async fn recover_swaps_from_apollo_transactions(
    bitcoin_wallet: &dyn BitcoinWallet,
    seed: &Seed,
    db: &(dyn Database + Send + Sync),
    on_recovered: impl Fn(Uuid),
) -> Result<ApolloRecovery> {
    swap_bob::apollo::recover_swaps_from_apollo_transactions(bitcoin_wallet, seed, db, on_recovered)
        .await
}
