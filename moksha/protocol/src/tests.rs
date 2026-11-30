use super::{EngineEvent, SeedPhrase, WalletBackupExport, WalletSetupChoice, WalletSetupResponse};

const SEED: &str = "sensitive seed words must never be logged";

#[wasm_bindgen_test::wasm_bindgen_test]
fn sensitive_values_are_redacted_from_debug_output() {
    let values = [
        (
            format!(
                "{:?}",
                WalletSetupResponse::Choice(WalletSetupChoice::ExistingSeed {
                    seed: SEED.split_whitespace().map(str::to_owned).collect()
                })
            ),
            SEED,
        ),
        (
            format!(
                "{:?}",
                EngineEvent::SeedPhrase(SeedPhrase {
                    query_id: "seed-query".to_owned(),
                    seed: SEED.to_owned(),
                })
            ),
            SEED,
        ),
        (
            format!(
                "{:?}",
                WalletBackupExport {
                    query_id: "q".into(),
                    filename: "backup.zip".into(),
                    archive: vec![42, 99],
                }
            ),
            "42",
        ),
        (
            format!(
                "{:?}",
                WalletSetupChoice::Backup {
                    archive: vec![42, 99],
                }
            ),
            "42",
        ),
    ];

    for (value, secret) in values {
        assert!(value.contains("[REDACTED]"), "{value}");
        assert!(!value.contains(secret), "{value}");
    }
}
