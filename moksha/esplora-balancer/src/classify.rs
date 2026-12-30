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
            EsploraError::WrongChain { .. } => Verdict::TryAnother,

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

    fn timeout() -> EsploraError {
        EsploraError::Timeout {
            operation: "a test",
            deadline: Duration::from_secs(1),
        }
    }

    fn not_found(absence: Absence) -> EsploraError {
        EsploraError::NotFound {
            operation: "a test",
            absence,
            message: "Not Found".into(),
        }
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn only_an_answer_about_the_chain_stops_the_search() {
        let cases: Vec<(&str, Box<dyn Classify>, Verdict)> = vec![
            ("a stall", Box::new(timeout()), Verdict::TryAnother),
            (
                "an absent transaction",
                Box::new(not_found(Absence::IsAnAnswer)),
                Verdict::Answer,
            ),
            (
                "a missing endpoint",
                Box::new(not_found(Absence::MeansBrokenBackend)),
                Verdict::TryAnother,
            ),
            ("HTTP 408", Box::new(http(408)), Verdict::TryAnother),
            ("HTTP 429", Box::new(http(429)), Verdict::TryAnother),
            ("HTTP 500", Box::new(http(500)), Verdict::TryAnother),
            ("HTTP 502", Box::new(http(502)), Verdict::TryAnother),
            ("HTTP 503", Box::new(http(503)), Verdict::TryAnother),
            ("HTTP 504", Box::new(http(504)), Verdict::TryAnother),
            ("HTTP 400", Box::new(http(400)), Verdict::TryAnother),
            ("HTTP 401", Box::new(http(401)), Verdict::TryAnother),
            ("HTTP 403", Box::new(http(403)), Verdict::TryAnother),
            ("HTTP 405", Box::new(http(405)), Verdict::TryAnother),
            ("HTTP 422", Box::new(http(422)), Verdict::TryAnother),
            (
                "an unrecognised error",
                Box::new(anyhow::anyhow!("something in the caller went wrong")),
                Verdict::Answer,
            ),
            (
                "a stall wrapped in context",
                Box::new(
                    anyhow::Error::new(timeout())
                        .context("failed to determine the status of a script")
                        .context("failed to run the swap"),
                ),
                Verdict::TryAnother,
            ),
        ];

        for (case, error, verdict) in cases {
            assert_eq!(error.verdict(), verdict, "{case}");
        }
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn only_a_429_is_reported_as_rate_limiting() {
        let cases: Vec<(&str, Box<dyn Classify>, bool)> = vec![
            ("HTTP 429", Box::new(http(429)), true),
            (
                "a 429 returned before the deadline",
                Box::new(crate::deadline::WithinError::Work(
                    anyhow::Error::new(http(429)).context("scan failed"),
                )),
                true,
            ),
            (
                "an expired deadline",
                Box::new(crate::deadline::WithinError::<EsploraError>::Timeout(
                    timeout(),
                )),
                false,
            ),
            ("HTTP 400", Box::new(http(400)), false),
            ("HTTP 403", Box::new(http(403)), false),
            ("HTTP 408", Box::new(http(408)), false),
            ("HTTP 500", Box::new(http(500)), false),
            ("HTTP 502", Box::new(http(502)), false),
            ("HTTP 503", Box::new(http(503)), false),
            ("HTTP 504", Box::new(http(504)), false),
            ("a stall", Box::new(timeout()), false),
            (
                "a 429 wrapped in context",
                Box::new(
                    anyhow::Error::new(http(429))
                        .context("failed to fetch fee estimates")
                        .context("failed to start the swap"),
                ),
                true,
            ),
            (
                "an unrecognised error",
                Box::new(anyhow::anyhow!("something else")),
                false,
            ),
        ];

        for (case, error, rate_limited) in cases {
            assert_eq!(error.rate_limited(), rate_limited, "{case}");
        }
    }
}
