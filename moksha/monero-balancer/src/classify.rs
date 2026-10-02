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
    fn an_unreachable_node_is_not_an_answer() {
        let unreachable = InterfaceError::InterfaceError("connection refused".into());

        assert_eq!(unreachable.verdict(), Verdict::TryAnother);
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn a_node_that_refuses_the_browser_is_passed_over_rather_than_retried() {
        let cors = InterfaceError::InterfaceError("failed to fetch".into());

        assert_eq!(cors.verdict(), Verdict::TryAnother);
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn a_node_that_is_not_a_daemon_is_not_an_answer() {
        let nonsense = InterfaceError::InvalidInterface("response wasn't utf-8".into());

        assert_eq!(nonsense.verdict(), Verdict::TryAnother);
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    fn a_fault_on_our_side_is_not_run_once_per_node() {
        let ours = InterfaceError::InternalError("range's from wasn't representable".into());

        assert_eq!(ours.verdict(), Verdict::Answer);
    }
}
