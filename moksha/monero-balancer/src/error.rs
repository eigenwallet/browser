use monero_interface::InterfaceError;
use std::time::Duration;

#[derive(Debug)]
pub enum Failure {
    Reported(InterfaceError),
    Stalled(Duration),
}

impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Reported(error) => write!(f, "{error}"),
            Self::Stalled(deadline) => {
                write!(f, "nothing came back within {}s", deadline.as_secs())
            }
        }
    }
}

impl std::error::Error for Failure {}

#[derive(Debug)]
pub struct Attempt {
    pub url: String,
    pub error: Failure,
}

#[derive(Debug)]
pub enum Error {
    Answered(InterfaceError),
    Exhausted {
        route: String,
        attempts: Vec<Attempt>,
    },
}

impl Error {
    pub fn any_attempt_stalled(&self) -> bool {
        let Self::Exhausted { attempts, .. } = self else {
            return false;
        };

        attempts
            .iter()
            .any(|attempt| matches!(attempt.error, Failure::Stalled(_)))
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Answered(error) => write!(f, "{error}"),
            Self::Exhausted { route, attempts } => {
                write!(
                    f,
                    "no Monero node could answer {route} ({} tried)",
                    attempts.len()
                )?;

                for (index, attempt) in attempts.iter().enumerate() {
                    write!(f, "; attempt {}: {}", index + 1, attempt.error)?;
                }

                Ok(())
            }
        }
    }
}

impl std::error::Error for Error {}

impl From<Error> for InterfaceError {
    fn from(error: Error) -> Self {
        match error {
            Error::Answered(error) => error,
            exhausted => InterfaceError::InterfaceError(exhausted.to_string()),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NoNodes;

impl std::fmt::Display for NoNodes {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("no Monero node URL was given")
    }
}

impl std::error::Error for NoNodes {}
