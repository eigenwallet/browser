use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Envelope {
    pub id: u64,
    pub command: Command,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Reply {
    pub id: u64,
    pub result: CommandResult,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum Command {
    Ping,

    CreateEsploraBalancer {
        urls: Vec<String>,
        deadline_ms: u64,
    },
    EsploraTipHeight {
        handle: u64,
    },
    EsploraRawTransaction {
        handle: u64,
        txid: String,
    },
    EsploraBroadcast {
        handle: u64,
        tx_hex: String,
    },
    EsploraCachedFeeEstimates {
        url: String,
        lifetime_ms: u64,
        concurrent_calls: usize,
        second_wave_delay_ms: u64,
    },
    EsploraCompositeTipAndGenesis {
        handle: u64,
    },

    CreateMoneroBalancer {
        urls: Vec<String>,
        deadline_ms: u64,
    },
    MoneroRequest {
        handle: u64,
        route: String,
        body: Vec<u8>,
    },
    MoneroDaemonHeight {
        handle: u64,
    },
    MoneroGetBlocksBin {
        handle: u64,
    },

    OpenDocument {
        name: String,
    },
    CloseDocument {
        handle: u64,
    },
    DocumentPut {
        handle: u64,
        key: String,
        value: String,
        durability: Durability,
    },
    DocumentEnsureDurable {
        handle: u64,
    },
    DocumentInspect {
        handle: u64,
    },
    ReadDocumentEntries {
        handle: u64,
    },
    CachePut {
        key: String,
        value: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Durability {
    BestEffort,
    Required,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocumentSnapshot {
    pub entries: BTreeMap<String, String>,
    pub is_durable: bool,
    pub records: u32,
    pub unflushed_bytes: u64,
    pub last_flush_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum CommandResult {
    Pong,
    Handle(u64),
    TipHeight(u32),
    RawTransaction(Option<String>),
    BroadcastOk,
    CachedFeeEstimates {
        first_wave: Vec<Vec<(u16, f64)>>,
        second_wave: Vec<(u16, f64)>,
    },
    TipAndGenesis {
        height: u32,
        genesis_hash: String,
    },
    Bytes(Vec<u8>),
    MoneroHeight(usize),
    MoneroBlockCount(usize),
    Done,
    Document(DocumentSnapshot),
    Entries(BTreeMap<String, String>),
    Error(ErrorInfo),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ErrorInfo {
    pub message: String,
    pub exhausted: bool,
    pub attempt_count: Option<usize>,
    pub any_timed_out: bool,
    pub any_stalled: bool,
}
