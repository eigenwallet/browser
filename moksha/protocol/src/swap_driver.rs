use crate::swap_start::SwapSetupErrorKind;
use serde::Serialize;
use typeshare::typeshare;

#[typeshare]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SwapDriverKind {
    Start,
    Resume,
}

#[typeshare]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SwapDriverPhase {
    Initiating,
    Running,
    WaitingRetry,
    Stopping,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct SwapDriverSnapshot {
    pub swap_id: String,
    pub run_id: String,
    pub kind: SwapDriverKind,
    pub flow_id: Option<String>,
    pub phase: SwapDriverPhase,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct SwapDriverTransition {
    pub swap_id: String,
    pub run_id: String,
    pub kind: SwapDriverKind,
    pub flow_id: Option<String>,
    pub transition: SwapDriverTransitionKind,
}

#[typeshare]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum SwapDriverTransitionKind {
    Started,
    Running,
    WaitingRetry,
    Stopping,
    Completed,
    Cancelled,
    StoppedBeforeLock {
        kind: SwapSetupErrorKind,
    },
    Failed {
        error: String,
        kind: SwapSetupErrorKind,
    },
}
