use serde::Serialize;
use typeshare::typeshare;

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum ResumableSwap {
    Ready(ReadyResumableSwap),
    Blocked(BlockedResumableSwap),
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ReadyResumableSwap {
    pub swap_id: String,
    pub maker_peer_id: String,
    #[typeshare(serialized_as = "number")]
    pub btc_amount: u64,
    #[typeshare(serialized_as = "number")]
    pub xmr_amount: u64,
    #[typeshare(serialized_as = "number")]
    pub btc_lock_fee: u64,
    pub cancel_timelock: u32,
    pub punish_timelock: u32,
    pub state_name: String,
    pub updated_at: String,
    pub warnings: Vec<StorageWarning>,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct BlockedResumableSwap {
    pub swap_id: Option<String>,
    pub key_class: StorageKeyClass,
    pub reason: StorageIssueReason,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct PastSwapsPage {
    pub swaps: Vec<PastSwapRow>,
    pub offset: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_offset: Option<u32>,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum PastSwapRow {
    Readable(PastSwap),
    Unreadable(UnreadablePastSwap),
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct UnreadablePastSwap {
    pub swap_id: String,
    #[typeshare(serialized_as = "number")]
    pub finished_at_micros: i64,
    pub error: String,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct PastSwap {
    pub swap_id: String,
    #[typeshare(serialized_as = "number")]
    pub btc_amount: u64,
    #[typeshare(serialized_as = "number")]
    pub xmr_amount: u64,
    pub state_name: String,
    #[typeshare(serialized_as = "number")]
    pub finished_at_micros: i64,
    pub transactions: Vec<SwapTransaction>,
    pub monero_receive_address: String,
    pub states: Vec<SwapStateEntry>,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct SwapStateEntry {
    pub state_name: String,
    #[typeshare(serialized_as = "number")]
    pub entered_at_micros: i64,
}

#[typeshare]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub enum SwapTransactionKind {
    BitcoinLock,
    BitcoinApollo,
    MoneroLock,
    MoneroRedeem,
    BitcoinCancel,
    BitcoinRefund,
    BitcoinPartialRefund,
    BitcoinEarlyRefund,
    BitcoinAmnesty,
    BitcoinWithhold,
    BitcoinMercy,
}

impl SwapTransactionKind {
    pub fn is_bitcoin(self) -> bool {
        !matches!(self, Self::MoneroLock | Self::MoneroRedeem)
    }
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct SwapTransaction {
    pub kind: SwapTransactionKind,
    pub txid: String,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct StorageWarning {
    pub key_class: StorageKeyClass,
    pub reason: StorageIssueReason,
}

#[typeshare]
#[derive(Clone, Copy, Debug, Ord, PartialOrd, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum StorageKeyClass {
    DocumentKey,
    MakerPeer,
    MoneroAddress,
    TransferProof,
    AutoResume,
    ApolloProgress,
    StateEntry,
    PeerAddress,
}

#[typeshare]
#[derive(Clone, Copy, Debug, Ord, PartialOrd, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum StorageIssueReason {
    MalformedKey,
    InvalidValue,
    ConcurrentValues,
    AmbiguousStamp,
    InvalidState,
}
