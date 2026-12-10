use serde::{Deserialize, Serialize};
use swap_bob::progress::LockBitcoinDetails;
use swap_p2p::protocols::swap_setup::bob::SwapSetupProgress;
use typeshare::typeshare;

#[typeshare]
#[derive(Debug, Serialize)]
pub struct SwapStartRequest {
    pub flow_id: String,
    pub request_id: Option<String>,
    pub step: SwapStartStep,
    pub answered: bool,
}

#[typeshare]
#[derive(Debug, Clone, Default, Serialize)]
pub struct SwapStartContext {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub website_origin: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bitcoin_refund_address: Option<String>,
}

#[typeshare]
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum SwapStartStep {
    Starting { swap_id: String },
    Approve {
        details: LockBitcoinDetails,
        context: SwapStartContext,
        #[typeshare(serialized_as = "number")]
        expiration_ts: u64,
        answer: Option<bool>,
    },
    Run { swap_id: String },
}

#[typeshare]
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum SwapStartProgress {
    ConnectingMoneroNode,
    EstimatingBitcoinFee,
    ConnectingMaker {
        #[serde(skip_serializing_if = "Option::is_none")]
        failed_dial: Option<FailedMakerDial>,
    },
    CheckingMoneroNode,
    SwapSetup(SwapSetupProgress),
}

#[typeshare]
#[derive(Debug, Clone, Serialize)]
pub struct FailedMakerDial {
    pub error: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[typeshare(serialized_as = "Option<number>")]
    pub next_dial_at_ms: Option<f64>,
}

#[typeshare]
#[derive(Debug, Deserialize)]
#[serde(tag = "type", content = "content")]
pub enum SwapStartResponse {
    Approval(bool),
}

#[typeshare]
#[derive(Debug, Serialize)]
pub struct LockBitcoinApproval {
    pub request_id: String,
    pub details: LockBitcoinDetails,
    #[typeshare(serialized_as = "number")]
    pub expiration_ts: u64,
    pub answer: Option<bool>,
}

#[typeshare]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub enum SwapSetupErrorKind {
    MakerUnavailable,
    MakerIncompatible,
    AmountNotAccepted,
    InsufficientBitcoin,
    CaptchaFailed,
    InvalidAddress,
    WalletBusy,
    OfferExpired,
    SetupInterrupted,
    ExtensionDisconnected,
    NoMoneroNode,
    StorageNotDurable,
    Other,
}
