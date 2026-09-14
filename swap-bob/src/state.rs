use swap_machine::bob::BobState;

pub fn has_already_processed_transfer_proof(state: &BobState) -> bool {
    matches!(
        state,
        |BobState::XmrLockTransactionSeen { .. }| BobState::XmrLocked(..)
            | BobState::EncSigReadyToBeSent { .. }
            | BobState::EncSigSent { .. }
            | BobState::BtcRedeemed(..)
            | BobState::XmrRedeemConstructed { .. }
            | BobState::XmrRedeemPublished { .. }
            | BobState::XmrRedeemed { .. }
    )
}

pub fn is_run_at_most_once(state: &BobState) -> bool {
    matches!(
        state,
        BobState::BtcPunished { .. } | BobState::BtcWithheld(..)
    )
}
