use monero_interface::InterfaceError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Answer,
    TryAnother,
}

pub trait Classify {
    fn verdict(&self) -> Verdict;
}

impl Classify for InterfaceError {
    fn verdict(&self) -> Verdict {
        match self {
            InterfaceError::InterfaceError(_) => Verdict::TryAnother,

            InterfaceError::InvalidInterface(_) => Verdict::TryAnother,

            InterfaceError::InternalError(_) => Verdict::Answer,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn only_a_fault_on_our_side_stops_the_search() {
        for (case, error, verdict) in [
            (
                "an unreachable node",
                InterfaceError::InterfaceError("connection refused".into()),
                Verdict::TryAnother,
            ),
            (
                "a node that refuses the browser",
                InterfaceError::InterfaceError("failed to fetch".into()),
                Verdict::TryAnother,
            ),
            (
                "a node that is not a daemon",
                InterfaceError::InvalidInterface("response wasn't utf-8".into()),
                Verdict::TryAnother,
            ),
            (
                "a fault on our side",
                InterfaceError::InternalError("range's from wasn't representable".into()),
                Verdict::Answer,
            ),
        ] {
            assert_eq!(error.verdict(), verdict, "{case}");
        }
    }
}
