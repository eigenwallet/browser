use serde::{Deserialize, Serialize};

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
