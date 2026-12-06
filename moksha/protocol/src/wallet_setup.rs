#[cfg(doc)]
use crate::{command::Command, swap_start::LockBitcoinApproval};
use serde::{Deserialize, Serialize};
use typeshare::typeshare;

#[typeshare]
#[derive(Debug, Serialize)]
pub struct WalletSetupRequest {
    pub request_id: String,
    pub step: WalletSetupStep,
    pub answered: bool,
}

#[typeshare]
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum SeedChoiceError {
    InvalidSeedPhrase { message: String },
    InvalidBackup { message: String },
}

#[typeshare]
#[derive(Clone, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum WalletSetupStep {
    Introduction,
    ChooseSeed {
        wallets: Vec<RememberedWallet>,
    },
    SeedDetails {
        route: WalletSetupRoute,
        error: Option<SeedChoiceError>,
        wallets: Vec<RememberedWallet>,
    },
    BackupSeed {
        first_wallet_setup: bool,
    },
}

impl std::fmt::Debug for WalletSetupStep {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Introduction => formatter.write_str("Introduction"),
            Self::ChooseSeed { wallets } => formatter
                .debug_struct("ChooseSeed")
                .field("wallets", &wallets.len())
                .finish(),
            Self::SeedDetails {
                route,
                error,
                wallets,
            } => formatter
                .debug_struct("SeedDetails")
                .field("route", route)
                .field("error", error)
                .field("wallets", &wallets.len())
                .finish(),
            Self::BackupSeed { first_wallet_setup } => formatter
                .debug_struct("BackupSeed")
                .field("first_wallet_setup", first_wallet_setup)
                .finish(),
        }
    }
}

#[typeshare]
#[derive(Deserialize)]
#[serde(tag = "type", content = "content")]
pub enum WalletSetupResponse {
    Continue,
    Back,
    Restart,
    Route(WalletSetupRoute),
    Choice(WalletSetupChoice),
    BackupConfirmed(bool),
}

impl std::fmt::Debug for WalletSetupResponse {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Continue => formatter.write_str("Continue"),
            Self::Back => formatter.write_str("Back"),
            Self::Restart => formatter.write_str("Restart"),
            Self::Route(route) => formatter.debug_tuple("Route").field(route).finish(),
            Self::Choice(choice) => formatter.debug_tuple("Choice").field(choice).finish(),
            Self::BackupConfirmed(confirmed) => formatter
                .debug_tuple("BackupConfirmed")
                .field(confirmed)
                .finish(),
        }
    }
}

#[typeshare]
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum WalletSetupRoute {
    Open,
    New,
    Existing,
    Backup,
}

#[typeshare]
#[derive(Deserialize)]
#[serde(tag = "type", content = "content")]
pub enum WalletSetupChoice {
    Backup { archive: Vec<u8> },
    NewSeed,
    ExistingSeed { seed: Vec<String> },
    StoredSeed { id: String },
    ForgetSeed { id: String },
}

impl std::fmt::Debug for WalletSetupChoice {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Backup { .. } => formatter.write_str("Backup { archive: [REDACTED] }"),
            Self::NewSeed => formatter.write_str("NewSeed"),
            Self::ExistingSeed { .. } => formatter
                .debug_struct("ExistingSeed")
                .field("seed", &"[REDACTED]")
                .finish(),
            Self::StoredSeed { id } => formatter
                .debug_struct("StoredSeed")
                .field("id", id)
                .finish(),
            Self::ForgetSeed { id } => formatter
                .debug_struct("ForgetSeed")
                .field("id", id)
                .finish(),
        }
    }
}

#[typeshare]
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct RememberedWallet {
    pub id: String,
    pub created_at_ms: f64,
    pub finished_swaps: FinishedSwapCount,
}

#[typeshare]
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(tag = "type", content = "content")]
pub enum FinishedSwapCount {
    Counted(u32),
    Unreadable(String),
}
