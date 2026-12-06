use super::*;
use bitcoin::Amount;
use wasm_bindgen_test::wasm_bindgen_test;

#[wasm_bindgen_test]
fn the_first_typed_cause_in_the_chain_decides_the_kind() {
    let cases = [
        (
            anyhow::Error::from(LockFundsError::LockTooHigh {
                available: Amount::from_sat(1),
                lock: Amount::from_sat(2),
            })
            .context("Could not estimate the lock transaction fee"),
            SwapSetupErrorKind::InsufficientBitcoin,
        ),
        (
            anyhow::Error::from(StartSwapError::AmountOutsideLimits {
                min: 10_000,
                max: 20_000,
                asked: 5_000,
            }),
            SwapSetupErrorKind::AmountNotAccepted,
        ),
        (
            anyhow::Error::from(StartSwapError::StorageNotDurable(anyhow::anyhow!(
                "QuotaExceededError"
            ))),
            SwapSetupErrorKind::StorageNotDurable,
        ),
        (
            anyhow::Error::from(CaptchaError::MakerUnavailable),
            SwapSetupErrorKind::MakerUnavailable,
        ),
        (
            anyhow::Error::from(RegistryError::WalletReplacement),
            SwapSetupErrorKind::WalletBusy,
        ),
        (
            anyhow::Error::from(CaptchaAnswerError::CaptchaTimedOut),
            SwapSetupErrorKind::CaptchaFailed,
        ),
        (
            anyhow::Error::from(MakerSetupError::BalanceTooLow {
                buy: Amount::from_sat(1),
            })
            .context("A network error occurred while setting up the swap"),
            SwapSetupErrorKind::AmountNotAccepted,
        ),
        (
            anyhow::Error::from(MakerSetupError::SwapRejected(
                SwapSetupError::InvalidDleqProof,
            )),
            SwapSetupErrorKind::MakerIncompatible,
        ),
        (
            anyhow::Error::from(MakerSetupError::InvalidSetupData(
                "The encrypted signature does not verify".to_owned(),
            ))
            .context("A network error occurred while setting up the swap"),
            SwapSetupErrorKind::MakerIncompatible,
        ),
        (
            anyhow::Error::from(MakerSetupError::Timeout { seconds: 120 })
                .context("We failed to setup the swap in the allotted time"),
            SwapSetupErrorKind::MakerUnavailable,
        ),
        (
            anyhow::anyhow!("The selected maker has not quoted yet")
                .context("hCaptcha rejected the response"),
            SwapSetupErrorKind::Other,
        ),
    ];

    for (error, kind) in cases {
        assert_eq!(stop_reason(&error), kind, "{error:#}");
    }
}
