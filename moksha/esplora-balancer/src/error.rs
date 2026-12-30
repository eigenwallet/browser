use crate::classify::{Classify, Verdict};
use bdk_esplora::esplora_client::Error as ClientError;
use bdk_wallet::bitcoin::BlockHash;
use std::time::Duration;

const MAX_MESSAGE_CHARS: usize = 1_000;

#[derive(Debug, Clone, Copy)]
pub enum Absence {
    IsAnAnswer,
    MeansBrokenBackend,
}

#[derive(Debug, Clone, Copy)]
pub struct Operation {
    pub name: &'static str,
    pub absence: Absence,
}

impl Operation {
    pub const fn may_be_absent(name: &'static str) -> Self {
        Self {
            name,
            absence: Absence::IsAnAnswer,
        }
    }

    pub const fn always_present(name: &'static str) -> Self {
        Self {
            name,
            absence: Absence::MeansBrokenBackend,
        }
    }
}

#[derive(Debug)]
pub enum EsploraError {
    WrongChain {
        expected: BlockHash,
        served: BlockHash,
    },
    Timeout {
        operation: &'static str,
        deadline: Duration,
    },
    Http {
        operation: &'static str,
        status: u16,
        message: String,
    },
    NotFound {
        operation: &'static str,
        absence: Absence,
        message: String,
    },
    Transport {
        operation: &'static str,
        message: String,
    },
    Parse {
        operation: &'static str,
        message: String,
    },
}

impl EsploraError {
    pub fn from_client(operation: Operation, error: &ClientError) -> Self {
        let Operation { name, absence } = operation;
        let operation = name;

        if let ClientError::Reqwest(error) = error {
            if error.is_decode() {
                return Self::Parse {
                    operation,
                    message: error.to_string(),
                };
            }

            return Self::Transport {
                operation,
                message: error.to_string(),
            };
        }

        if let ClientError::HttpResponse { status, message } = error {
            if *status == 404 {
                return Self::NotFound {
                    operation,
                    absence,
                    message: shortened(message),
                };
            }

            return Self::Http {
                operation,
                status: *status,
                message: shortened(message),
            };
        }

        if matches!(
            error,
            ClientError::TransactionNotFound(_)
                | ClientError::HeaderHeightNotFound(_)
                | ClientError::HeaderHashNotFound(_)
        ) {
            return Self::NotFound {
                operation,
                absence,
                message: error.to_string(),
            };
        }

        Self::Parse {
            operation,
            message: error.to_string(),
        }
    }

    pub fn operation(&self) -> &'static str {
        match self {
            Self::WrongChain { .. } => crate::operations::GENESIS.name,
            Self::Timeout { operation, .. }
            | Self::Http { operation, .. }
            | Self::NotFound { operation, .. }
            | Self::Transport { operation, .. }
            | Self::Parse { operation, .. } => operation,
        }
    }

    pub fn may_have_been_received(&self) -> bool {
        match self {
            Self::WrongChain { .. } => false,
            Self::Timeout { .. } => true,
            Self::Transport { .. } => true,
            Self::Parse { .. } => true,
            Self::NotFound { .. } => false,
            Self::Http { status, .. } => match status {
                408 | 429 => true,
                500..=599 => true,
                _ => false,
            },
        }
    }
}

fn shortened(message: &str) -> String {
    message.chars().take(MAX_MESSAGE_CHARS).collect()
}

impl std::fmt::Display for EsploraError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Timeout {
                operation,
                deadline,
            } => write!(
                f,
                "esplora did not answer {operation} within {}s",
                deadline.as_secs()
            ),
            Self::Http {
                operation,
                status,
                message,
            } => write!(
                f,
                "esplora answered {operation} with HTTP {status}: {message}"
            ),
            Self::NotFound {
                operation, message, ..
            } => {
                write!(f, "esplora does not have {operation}: {message}")
            }
            Self::Transport { operation, message } => {
                write!(f, "esplora could not be reached for {operation}: {message}")
            }
            Self::WrongChain { expected, served } => write!(
                f,
                "Esplora serves a different chain (genesis {served}, expected {expected}). Check the URLs in Settings."
            ),
            Self::Parse { operation, message } => write!(
                f,
                "esplora answered {operation} with something unreadable: {message}"
            ),
        }
    }
}

impl std::error::Error for EsploraError {}

#[derive(Debug)]
pub struct Attempt {
    pub url: String,
    pub error: anyhow::Error,
}

pub(super) fn log_attempts(operation: &str, attempts: &[Attempt], outcome: &str) {
    let failed = attempts.len();
    if failed == 0 {
        return;
    }

    let timeouts = attempts
        .iter()
        .filter(|a| {
            a.error.chain().any(|cause| {
                matches!(
                    cause.downcast_ref::<EsploraError>(),
                    Some(EsploraError::Timeout { .. })
                )
            })
        })
        .count();
    let rate_limited = attempts.iter().filter(|a| a.error.rate_limited()).count();
    if rate_limited > 0 {
        tracing::warn!(
            operation,
            outcome,
            failed,
            timeouts,
            rate_limited,
            "Esplora server rate limit"
        );
    } else {
        tracing::debug!(
            operation,
            outcome,
            failed,
            timeouts,
            "Esplora server failures"
        );
    }
}

fn timed_out(error: &anyhow::Error) -> bool {
    error
        .chain()
        .filter_map(|cause| cause.downcast_ref::<EsploraError>())
        .any(EsploraError::may_have_been_received)
}

#[derive(Debug)]
pub enum Error {
    Answered(anyhow::Error),
    Exhausted {
        operation: &'static str,
        attempts: Vec<Attempt>,
    },
}

impl Error {
    pub fn any_attempt_timed_out(&self) -> bool {
        match self {
            Self::Answered(error) => timed_out(error),
            Self::Exhausted { attempts, .. } => {
                attempts.iter().any(|attempt| timed_out(&attempt.error))
            }
        }
    }

    pub fn answer(&self) -> Option<&EsploraError> {
        let Self::Answered(error) = self else {
            return None;
        };

        error
            .chain()
            .find_map(|cause| cause.downcast_ref::<EsploraError>())
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Answered(error) => write!(f, "{error}"),
            Self::Exhausted {
                operation,
                attempts,
            } => {
                write!(
                    f,
                    "no esplora backend could answer {operation} ({} tried)",
                    attempts.len()
                )?;

                for attempt in attempts {
                    write!(f, "; {}: {}", attempt.url, attempt.error)?;
                }

                Ok(())
            }
        }
    }
}

impl std::error::Error for Error {}

impl Classify for Error {
    fn verdict(&self) -> Verdict {
        Verdict::Answer
    }
}
