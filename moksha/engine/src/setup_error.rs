use serde::Serialize;
use std::cell::RefCell;
use std::collections::HashMap;
use crate::btc_wallet::LockFundsError;
use crate::channel::StartStepError;
use crate::swap::StartSwapError;
use crate::swap_drivers::RegistryError;
use crate::transport::CaptchaError;
use swap_p2p::protocols::swap_setup::bob::Error as MakerSetupError;
use swap_p2p::protocols::swap_setup::SwapSetupError;
use typeshare::typeshare;
use uuid::Uuid;

#[typeshare]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[allow(dead_code)]
pub enum SwapSetupErrorKind {
    MakerUnavailable,
    MakerIncompatible,
    AmountNotAccepted,
    InsufficientBitcoin,
    CaptchaFailed,
    InvalidAddress,
    WalletBusy,
    OfferExpired,
    SetupInterrupted,
    ExtensionDisconnected,
    Other,
}

thread_local! {
    static STOPS_BEFORE_LOCK: RefCell<HashMap<Uuid, Option<SwapSetupErrorKind>>> =
        RefCell::new(HashMap::new());
}

pub(crate) fn record_stop_before_lock(swap_id: Uuid, kind: Option<SwapSetupErrorKind>) {
    STOPS_BEFORE_LOCK.with(|stops| stops.borrow_mut().insert(swap_id, kind));
}

pub(crate) fn take_stop_before_lock(swap_id: &Uuid) -> Option<Option<SwapSetupErrorKind>> {
    STOPS_BEFORE_LOCK.with(|stops| stops.borrow_mut().remove(swap_id))
}

pub(crate) fn stop_reason(error: &anyhow::Error) -> SwapSetupErrorKind {
    use SwapSetupErrorKind as Kind;

    if find::<LockFundsError>(error).is_some() {
        return Kind::InsufficientBitcoin;
    }
    if let Some(start) = find::<StartSwapError>(error) {
        return match start {
            StartSwapError::MakerNotSubscribed | StartSwapError::MakerNotQuoted => {
                Kind::MakerUnavailable
            }
            StartSwapError::AmountOutsideLimits { .. } => Kind::AmountNotAccepted,
            StartSwapError::MoneroAddress { .. }
            | StartSwapError::BitcoinAddress { .. }
            | StartSwapError::BitcoinAddressNetwork { .. } => Kind::InvalidAddress,
        };
    }
    if let Some(captcha) = find::<CaptchaError>(error) {
        return match captcha {
            CaptchaError::Rejected(_) | CaptchaError::VerificationTimedOut => Kind::CaptchaFailed,
            CaptchaError::MakerUnavailable => Kind::MakerUnavailable,
        };
    }
    if find::<StartStepError>(error).is_some() {
        return Kind::CaptchaFailed;
    }
    if find::<RegistryError>(error).is_some() {
        return Kind::WalletBusy;
    }
    if let Some(setup) = find::<MakerSetupError>(error) {
        return maker_setup_kind(setup);
    }
    Kind::Other
}

fn find<T>(error: &anyhow::Error) -> Option<&T>
where
    T: std::error::Error + Send + Sync + 'static,
{
    error
        .downcast_ref::<T>()
        .or_else(|| error.chain().find_map(|cause| cause.downcast_ref::<T>()))
}

fn maker_setup_kind(error: &MakerSetupError) -> SwapSetupErrorKind {
    use SwapSetupErrorKind as Kind;

    match error {
        MakerSetupError::NoSwapsAccepted
        | MakerSetupError::Other
        | MakerSetupError::Timeout { .. }
        | MakerSetupError::Protocol(_) => Kind::MakerUnavailable,
        MakerSetupError::AmountBelowMinimum { .. }
        | MakerSetupError::AmountAboveMaximum { .. }
        | MakerSetupError::BalanceTooLow { .. } => Kind::AmountNotAccepted,
        MakerSetupError::BlockchainNetworkMismatch { .. }
        | MakerSetupError::InvalidSetupData(_) => Kind::MakerIncompatible,
        MakerSetupError::SwapRejected(rejection) => match rejection {
            SwapSetupError::TxLockTooManyInputs { .. }
            | SwapSetupError::SwapFeesExceedBudget { .. }
            | SwapSetupError::AntiSpamDepositTooSmall { .. }
            | SwapSetupError::AntiSpamDepositRatioTooHigh { .. } => Kind::AmountNotAccepted,
            SwapSetupError::InvalidDleqProof => Kind::MakerIncompatible,
            SwapSetupError::InvalidFeeProposal(_)
            | SwapSetupError::TransactionFeeTooLow { .. }
            | SwapSetupError::LockInputVerificationFailed
            | SwapSetupError::LockInputVerificationInconclusive => Kind::Other,
        },
    }
}

#[cfg(test)]
mod tests;
