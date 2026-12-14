use crate::swap_record::{SwapStateEntry, SwapTransaction, SwapTransactionKind};
use serde::Serialize;
use typeshare::typeshare;

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct WalletTransaction {
    pub txid: String,
    #[typeshare(serialized_as = "number")]
    pub received_sats: u64,
    #[typeshare(serialized_as = "number")]
    pub sent_sats: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[typeshare(serialized_as = "Option<number>")]
    pub fee_sats: Option<u64>,
    pub confirmation: WalletTransactionConfirmation,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub swap: Option<WalletTransactionSwap>,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum WalletTransactionConfirmation {
    Confirmed {
        height: u32,
        #[typeshare(serialized_as = "number")]
        time: u64,
    },
    Unconfirmed {
        #[serde(skip_serializing_if = "Option::is_none")]
        #[typeshare(serialized_as = "Option<number>")]
        last_seen: Option<u64>,
    },
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct WalletTransactionSwap {
    pub swap_id: String,
    pub kind: SwapTransactionKind,
    #[typeshare(serialized_as = "number")]
    pub btc_amount: u64,
    #[typeshare(serialized_as = "number")]
    pub xmr_amount: u64,
    pub state_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[typeshare(serialized_as = "Option<number>")]
    pub finished_at_micros: Option<i64>,
    pub transactions: Vec<SwapTransaction>,
    pub monero_receive_address: String,
    pub states: Vec<SwapStateEntry>,
}

#[typeshare]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WalletOperationKind {
    Setup,
    Sync,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum WalletOperationOutcome {
    Completed,
    Failed { error: String },
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct WalletOperationCompletion {
    pub operation: WalletOperationKind,
    pub outcome: WalletOperationOutcome,
}

#[typeshare]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct WalletOperationStarted {
    pub operation: WalletOperationKind,
}

#[typeshare]
#[derive(Serialize)]
pub struct SeedPhrase {
    pub query_id: String,
    pub seed: String,
}

#[typeshare]
#[derive(Serialize)]
pub struct SupportAuthorization {
    pub query_id: String,
    pub authorization: String,
}

impl std::fmt::Debug for SupportAuthorization {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("SupportAuthorization")
            .field("query_id", &self.query_id)
            .field("authorization", &"[REDACTED]")
            .finish()
    }
}

#[typeshare]
#[derive(Serialize)]
pub struct WalletBackupExport {
    pub query_id: String,
    pub filename: String,
    pub archive: Vec<u8>,
}

impl std::fmt::Debug for WalletBackupExport {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("WalletBackupExport")
            .field("query_id", &self.query_id)
            .field("archive", &"[REDACTED]")
            .finish()
    }
}

impl std::fmt::Debug for SeedPhrase {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("SeedPhrase")
            .field("query_id", &self.query_id)
            .field("seed", &"[REDACTED]")
            .finish()
    }
}

#[typeshare]
#[derive(Debug, Serialize)]
pub struct WalletReady {
    pub fingerprint: String,
    pub address: String,
    pub network: String,
    pub peer_id: String,
}

#[typeshare]
#[derive(Debug, Serialize)]
pub struct BitcoinWalletStatus {
    #[typeshare(serialized_as = "number")]
    pub confirmed_sats: u64,
    #[typeshare(serialized_as = "number")]
    pub pending_sats: u64,
    #[typeshare(serialized_as = "number")]
    pub max_giveable_sats: u64,
    #[typeshare(serialized_as = "number")]
    pub max_giveable_fee_sats: u64,
    pub chain_height: u32,
    pub address: String,
}
