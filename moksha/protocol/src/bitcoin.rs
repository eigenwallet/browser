use serde::{Deserialize, Serialize};
use typeshare::typeshare;

#[typeshare]
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BitcoinNetwork {
    Mainnet,
    Testnet,
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BitcoinLockEstimatePurpose {
    Entered,
    Min,
    Max,
    Quarter,
    Half,
    ThreeQuarters,
}

#[typeshare]
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(tag = "type", content = "content")]
pub enum BitcoinLockAmountInput {
    Entered {
        #[typeshare(serialized_as = "number")]
        entered_sats: u64,
    },
    Locked {
        #[typeshare(serialized_as = "number")]
        lock_sats: u64,
    },
}

#[typeshare]
#[derive(Debug, Serialize)]
pub struct BitcoinLockAmountEstimate {
    pub query_id: String,
    pub purpose: BitcoinLockEstimatePurpose,
    #[typeshare(serialized_as = "number")]
    pub entered_sats: u64,
    #[typeshare(serialized_as = "number")]
    pub lock_sats: u64,
    #[typeshare(serialized_as = "number")]
    pub fee_sats: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[typeshare(serialized_as = "Option<number>")]
    pub apollo_fee_sats: Option<u64>,
}
