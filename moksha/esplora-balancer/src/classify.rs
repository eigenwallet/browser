use crate::error::{Absence, EsploraError};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Answer,
    TryAnother,
}

pub trait Classify {
    fn verdict(&self) -> Verdict;

    fn rate_limited(&self) -> bool {
        false
    }
}

impl Classify for EsploraError {
    fn verdict(&self) -> Verdict {
        match self {
            EsploraError::Timeout { .. } => Verdict::TryAnother,

            EsploraError::Transport { .. } => Verdict::TryAnother,

            EsploraError::Parse { .. } => Verdict::TryAnother,

            EsploraError::NotFound { absence, .. } => match absence {
                Absence::IsAnAnswer => Verdict::Answer,
                Absence::MeansBrokenBackend => Verdict::TryAnother,
            },

            EsploraError::Http { status, .. } => http_verdict(*status),
        }
    }

    fn rate_limited(&self) -> bool {
        matches!(self, EsploraError::Http { status: 429, .. })
    }
}

impl Classify for anyhow::Error {
    fn verdict(&self) -> Verdict {
        self.chain()
            .find_map(|cause| cause.downcast_ref::<EsploraError>())
            .map_or(Verdict::Answer, EsploraError::verdict)
    }

    fn rate_limited(&self) -> bool {
        self.chain()
            .find_map(|cause| cause.downcast_ref::<EsploraError>())
            .is_some_and(EsploraError::rate_limited)
    }
}

fn http_verdict(_status: u16) -> Verdict {
    Verdict::TryAnother
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn http(status: u16) -> EsploraError {
        EsploraError::Http {
            operation: "a test",
            status,
            message: String::new(),
        }
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn a_stall_is_never_an_answer() {
        let timeout = EsploraError::Timeout {
            operation: "a test",
            deadline: Duration::from_secs(1),
        };

        assert_eq!(timeout.verdict(), Verdict::TryAnother);
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn absence_is_an_answer() {
        let missing = EsploraError::NotFound {
            operation: "a test",
            absence: Absence::IsAnAnswer,
            message: "transaction not found".into(),
        };

        assert_eq!(missing.verdict(), Verdict::Answer);
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn a_missing_endpoint_is_a_broken_backend_not_an_answer() {
        let missing = EsploraError::NotFound {
            operation: "fee estimates",
            absence: Absence::MeansBrokenBackend,
            message: "Not Found".into(),
        };

        assert_eq!(missing.verdict(), Verdict::TryAnother);
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn the_backend_talking_about_itself_is_not_an_answer() {
        for status in [408, 429, 500, 502, 503, 504] {
            assert_eq!(
                http(status).verdict(),
                Verdict::TryAnother,
                "HTTP {status} should move to the next backend",
            );
        }
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn a_status_esplora_chose_is_never_taken_for_an_answer_about_the_chain() {
        for status in [400, 401, 403, 405, 422] {
            assert_eq!(
                http(status).verdict(),
                Verdict::TryAnother,
                "HTTP {status} from esplora is esplora, not the chain",
            );
        }
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn only_a_429_is_reported_as_rate_limiting() {
        assert!(http(429).rate_limited());

        for status in [400, 403, 408, 500, 502, 503, 504] {
            assert!(
                !http(status).rate_limited(),
                "HTTP {status} is a backend being unwell, not a rate limit",
            );
        }

        assert!(
            !EsploraError::Timeout {
                operation: "a test",
                deadline: Duration::from_secs(1),
            }
            .rate_limited(),
            "a stall says nothing about a request budget",
        );
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn a_rate_limit_survives_being_wrapped_in_context() {
        let error = anyhow::Error::new(http(429))
            .context("failed to fetch fee estimates")
            .context("failed to start the swap");

        assert!(error.rate_limited());
        assert!(!anyhow::anyhow!("something else").rate_limited());
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn an_unrecognised_error_does_not_fan_out() {
        let error = anyhow::anyhow!("something in the caller went wrong");

        assert_eq!(error.verdict(), Verdict::Answer);
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn an_anyhow_chain_speaks_for_the_esplora_error_inside_it() {
        let error = anyhow::Error::new(EsploraError::Timeout {
            operation: "a test",
            deadline: Duration::from_secs(1),
        })
        .context("failed to determine the status of a script")
        .context("failed to run the swap");

        assert_eq!(error.verdict(), Verdict::TryAnother);
    }
}
