use crate::quote::QuoteWithAddress;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use strum::Display;
use swap_core::bitcoin;
use swap_core::bitcoin::Txid;
use swap_core::monero;
use swap_core::monero::MoneroAddressPool;
use swap_machine::bob::HermesProgress;
use swap_p2p::protocols::quote::BidQuote;
use typeshare::typeshare;
use uuid::Uuid;

#[typeshare]
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LockBitcoinDetails {
    #[typeshare(serialized_as = "number")]
    pub btc_lock_amount: bitcoin::Amount,
    #[typeshare(serialized_as = "number")]
    pub btc_network_fee: bitcoin::Amount,
    #[typeshare(serialized_as = "number")]
    pub xmr_receive_amount: monero::Amount,
    pub monero_receive_pool: MoneroAddressPool,
    #[typeshare(serialized_as = "string")]
    pub swap_id: Uuid,
    #[typeshare(serialized_as = "number")]
    pub btc_amnesty_amount: bitcoin::Amount,
    pub has_full_refund_signature: bool,
    pub cancel_timelock: bitcoin::CancelTimelock,
    pub punish_timelock: bitcoin::PunishTimelock,
    #[typeshare(serialized_as = "Option<number>")]
    pub btc_apollo_fee: Option<bitcoin::Amount>,
}

#[typeshare]
#[derive(Debug, Display, Clone, Serialize)]
pub enum HermesProgressKind {
    None,
    Constructing,
    Constructed,
    Published,
    Confirmed,
}

impl From<&HermesProgress> for HermesProgressKind {
    fn from(progress: &HermesProgress) -> Self {
        match progress {
            HermesProgress::None => HermesProgressKind::None,
            HermesProgress::Constructing => HermesProgressKind::Constructing,
            HermesProgress::Constructed(_) => HermesProgressKind::Constructed,
            HermesProgress::Published(_) => HermesProgressKind::Published,
            HermesProgress::Confirmed(_) => HermesProgressKind::Confirmed,
        }
    }
}

#[derive(Debug, Serialize, Clone)]
#[typeshare]
pub struct TauriSwapProgressEventWrapper {
    #[typeshare(serialized_as = "string")]
    pub swap_id: Uuid,
    pub event: TauriSwapProgressEvent,
}

#[derive(Debug, Serialize, Clone)]
#[typeshare]
#[serde(tag = "type", content = "content")]
pub enum TauriSwapProgressEvent {
    Resuming,
    CheckingMoneroNodeConnectivity,
    ReceivedQuote(BidQuote),
    WaitingForBtcDeposit {
        #[typeshare(serialized_as = "string")]
        deposit_address: bitcoin::Address,
        #[typeshare(serialized_as = "number")]
        balance: bitcoin::Amount,
        #[typeshare(serialized_as = "number")]
        max_giveable: bitcoin::Amount,
        #[typeshare(serialized_as = "number")]
        min_bitcoin_lock_tx_fee: bitcoin::Amount,
        #[typeshare(serialized_as = "Option<number>")]
        apollo_fee: Option<bitcoin::Amount>,
        known_quotes: Vec<QuoteWithAddress>,
    },
    SwapSetupInflight {
        #[typeshare(serialized_as = "number")]
        btc_lock_amount: bitcoin::Amount,
    },
    RetrievingMoneroBlockheight,
    BtcLockPublishInflight,
    BtcLockTxInMempool {
        #[typeshare(serialized_as = "string")]
        btc_lock_txid: bitcoin::Txid,
        #[typeshare(serialized_as = "Option<number>")]
        btc_lock_confirmations: Option<u64>,
    },
    VerifyingXmrLockTx {
        #[typeshare(serialized_as = "string")]
        xmr_lock_txid: monero::TxHash,
    },
    XmrLockTxInMempool {
        #[typeshare(serialized_as = "string")]
        xmr_lock_txid: monero::TxHash,
        #[typeshare(serialized_as = "Option<number>")]
        xmr_lock_tx_confirmations: Option<u64>,
        #[typeshare(serialized_as = "number")]
        xmr_lock_tx_target_confirmations: u64,
    },
    InflightEncSig {
        p2p_sent: bool,
        hermes: HermesProgressKind,
    },
    EncryptedSignatureSent {
        hermes_used: bool,
    },
    ConstructingMoneroRedeem,
    PublishingMoneroRedeem {
        xmr_redeem_tx_hex: String,
    },
    WaitingForXmrConfirmationsBeforeRedeem {
        #[typeshare(serialized_as = "string")]
        xmr_lock_txid: monero::TxHash,
        #[typeshare(serialized_as = "number")]
        xmr_lock_tx_confirmations: u64,
        #[typeshare(serialized_as = "number")]
        xmr_lock_tx_target_confirmations: u64,
    },
    XmrRedeemPublished {
        #[typeshare(serialized_as = "Vec<string>")]
        xmr_redeem_txids: Vec<monero::TxHash>,
        xmr_receive_pool: MoneroAddressPool,
        xmr_redeem_tx_hex: String,
    },
    XmrRedeemed {
        #[typeshare(serialized_as = "Vec<string>")]
        xmr_redeem_txids: Vec<monero::TxHash>,
        xmr_receive_pool: MoneroAddressPool,
    },
    WaitingForCancelTimelockExpiration,
    CancelTimelockExpired,
    BtcCancelPublished {
        #[typeshare(serialized_as = "string")]
        btc_cancel_txid: Txid,
        #[typeshare(serialized_as = "number")]
        btc_cancel_confirmations: u32,
        #[typeshare(serialized_as = "number")]
        btc_cancel_target_confirmations: u32,
    },
    BtcCancelled {
        #[typeshare(serialized_as = "string")]
        btc_cancel_txid: Txid,
    },
    BtcEarlyRefundPublished {
        #[typeshare(serialized_as = "string")]
        btc_early_refund_txid: Txid,
    },
    BtcRefundPublished {
        #[typeshare(serialized_as = "string")]
        btc_refund_txid: Txid,
    },
    BtcPartialRefundPublished {
        #[typeshare(serialized_as = "string")]
        btc_partial_refund_txid: Txid,
        #[typeshare(serialized_as = "number")]
        btc_lock_amount: bitcoin::Amount,
        #[typeshare(serialized_as = "number")]
        btc_amnesty_amount: bitcoin::Amount,
    },
    BtcAmnestyPublished {
        #[typeshare(serialized_as = "string")]
        btc_amnesty_txid: Txid,
        #[typeshare(serialized_as = "number")]
        btc_lock_amount: bitcoin::Amount,
        #[typeshare(serialized_as = "number")]
        btc_amnesty_amount: bitcoin::Amount,
    },
    BtcEarlyRefunded {
        #[typeshare(serialized_as = "string")]
        btc_early_refund_txid: Txid,
    },
    BtcRefunded {
        #[typeshare(serialized_as = "string")]
        btc_refund_txid: Txid,
    },
    BtcPartiallyRefunded {
        #[typeshare(serialized_as = "string")]
        btc_partial_refund_txid: Txid,
        #[typeshare(serialized_as = "number")]
        btc_lock_amount: bitcoin::Amount,
        #[typeshare(serialized_as = "number")]
        btc_amnesty_amount: bitcoin::Amount,
    },
    WaitingForEarnestDepositTimelockExpiration {
        #[typeshare(serialized_as = "string")]
        btc_partial_refund_txid: Txid,
        #[typeshare(serialized_as = "number")]
        btc_lock_amount: bitcoin::Amount,
        #[typeshare(serialized_as = "number")]
        btc_amnesty_amount: bitcoin::Amount,
        #[typeshare(serialized_as = "number")]
        target_blocks: u32,
        #[typeshare(serialized_as = "number")]
        blocks_until_expiry: u32,
    },
    BtcAmnestyReceived {
        #[typeshare(serialized_as = "string")]
        btc_amnesty_txid: Txid,
        #[typeshare(serialized_as = "number")]
        btc_lock_amount: bitcoin::Amount,
        #[typeshare(serialized_as = "number")]
        btc_amnesty_amount: bitcoin::Amount,
    },
    BtcWithholdPublished {
        #[typeshare(serialized_as = "string")]
        btc_withhold_txid: Txid,
        #[typeshare(serialized_as = "number")]
        btc_lock_amount: bitcoin::Amount,
        #[typeshare(serialized_as = "number")]
        btc_amnesty_amount: bitcoin::Amount,
    },
    BtcWithheld {
        #[typeshare(serialized_as = "string")]
        btc_withhold_txid: Txid,
        #[typeshare(serialized_as = "number")]
        btc_lock_amount: bitcoin::Amount,
        #[typeshare(serialized_as = "number")]
        btc_amnesty_amount: bitcoin::Amount,
    },
    BtcMercyPublished {
        #[typeshare(serialized_as = "string")]
        btc_mercy_txid: Txid,
        #[typeshare(serialized_as = "number")]
        btc_lock_amount: bitcoin::Amount,
        #[typeshare(serialized_as = "number")]
        btc_amnesty_amount: bitcoin::Amount,
    },
    BtcMercyConfirmed {
        #[typeshare(serialized_as = "string")]
        btc_mercy_txid: Txid,
        #[typeshare(serialized_as = "number")]
        btc_lock_amount: bitcoin::Amount,
        #[typeshare(serialized_as = "number")]
        btc_amnesty_amount: bitcoin::Amount,
    },
    BtcPunished,
    AttemptingCooperativeRedeem,
    CooperativeRedeemAccepted,
    CooperativeRedeemRejected {
        reason: String,
    },
    #[serde(rename = "Released")]
    ReleasedEvent {
        #[typeshare(serialized_as = "Option<number>")]
        next_auto_resume_at_unix_ms: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        retry_id: Option<String>,
    },
}

impl TauriSwapProgressEvent {
    #[allow(non_upper_case_globals)]
    pub const Released: Self = Self::ReleasedEvent {
        next_auto_resume_at_unix_ms: None,
        retry_id: None,
    };

    pub fn retrying(next_auto_resume_at_unix_ms: u64, retry_id: String) -> Self {
        Self::ReleasedEvent {
            next_auto_resume_at_unix_ms: Some(next_auto_resume_at_unix_ms),
            retry_id: Some(retry_id),
        }
    }
}

#[async_trait::async_trait]
pub trait SwapProgressEmitter: Send + Sync + 'static {
    fn emit_swap_progress_event(&self, swap_id: Uuid, event: TauriSwapProgressEvent);

    async fn request_bitcoin_approval(
        &self,
        details: LockBitcoinDetails,
        timeout_secs: u64,
    ) -> Result<bool>;
}

#[async_trait::async_trait]
impl SwapProgressEmitter for Option<Arc<dyn SwapProgressEmitter>> {
    fn emit_swap_progress_event(&self, swap_id: Uuid, event: TauriSwapProgressEvent) {
        let Some(emitter) = self else {
            return;
        };

        emitter.emit_swap_progress_event(swap_id, event);
    }

    async fn request_bitcoin_approval(
        &self,
        details: LockBitcoinDetails,
        timeout_secs: u64,
    ) -> Result<bool> {
        let Some(emitter) = self else {
            return Ok(true);
        };

        emitter
            .request_bitcoin_approval(details, timeout_secs)
            .await
    }
}
