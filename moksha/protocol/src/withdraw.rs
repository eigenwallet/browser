#[cfg(doc)]
use crate::command::Command;
use serde::Serialize;
use typeshare::typeshare;

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BitcoinWithdrawRequest {
    pub flow_id: String,
    pub step: BitcoinWithdrawStep,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BitcoinWithdrawDetails {
    pub txid: String,
    pub address: String,
    #[typeshare(serialized_as = "number")]
    pub amount_sats: u64,
    #[typeshare(serialized_as = "number")]
    pub fee_sats: u64,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum BitcoinWithdrawStep {
    Building,
    Confirm {
        request_id: String,
        details: BitcoinWithdrawDetails,
    },
    Publishing { details: BitcoinWithdrawDetails },
    Published { details: BitcoinWithdrawDetails },
    Discarded {
        reason: BitcoinWithdrawDiscardReason,
    },
    Failed {
        error: String,
        maybe_published: bool,
    },
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum BitcoinWithdrawDiscardReason {
    Rejected,
    TimedOut,
}
