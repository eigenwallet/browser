use serde::Serialize;
use typeshare::typeshare;

#[typeshare]
#[derive(Debug, Clone, Serialize)]
pub struct CaptchaChallenge {
    pub request_id: String,
    pub maker_address: String,
    pub site_key: String,
    #[typeshare(serialized_as = "number")]
    pub timeout_secs: u64,
    pub required: bool,
    pub other_methods_running: bool,
}

#[typeshare]
#[derive(Debug, Clone, Serialize)]
pub struct CaptchaFinished {
    pub request_id: String,
    pub resolution: CaptchaResolution,
}

#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", content = "content")]
pub enum CaptchaResolution {
    Verified,
    Failed(String),
    Cancelled,
}
