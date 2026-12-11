use super::{
    BitcoinWithdrawDetails, BitcoinWithdrawDiscardReason, BitcoinWithdrawRequest,
    BitcoinWithdrawStep, Command, CommandName, DocumentDiagnostics, DocumentRole, EngineEvent,
    RestoreJournalStatus, SeedPhrase, StorageDiagnostics, StorageIssueReason, StorageIssueSeverity,
    StorageKeyClass, SwapStorageIssue, WalletBackupExport, WalletSetupChoice, WalletSetupResponse,
};
use serde_json::json;
use uuid::Uuid;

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

#[wasm_bindgen_test::wasm_bindgen_test]
fn storage_diagnostics_command_is_read_from_its_snake_case_name() {
    let command: Command = serde_json::from_value(json!({ "cmd": "storage_diagnostics" })).unwrap();

    assert!(matches!(command, Command::StorageDiagnostics));
    assert_eq!(command.name(), CommandName::StorageDiagnostics);
    assert_eq!(command.name().to_string(), "storage_diagnostics");
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn storage_diagnostics_event_has_the_shape_of_the_generated_bindings() {
    let swap_id = Uuid::from_u128(7);
    let event = EngineEvent::StorageDiagnostics(StorageDiagnostics {
        documents: vec![DocumentDiagnostics {
            role: DocumentRole::Swaps,
            file: "eigenwallet-browser-swaps-testnet-abc.automerge".to_owned(),
            bytes: 4_096,
            durable: false,
            unflushed_bytes: 128,
            last_flush_error: Some("QuotaExceededError".to_owned()),
            records: 12,
            changes: 10,
            ours_changes: 6,
            skipped_blobs: 1,
            heads: 2,
            missing_deps: 0,
        }],
        restore_journal: RestoreJournalStatus::Committed { bytes: 512 },
        swap_issues: vec![
            SwapStorageIssue {
                swap_id: Some(swap_id),
                key_class: StorageKeyClass::StateEntry,
                reason: StorageIssueReason::InvalidState,
                severity: StorageIssueSeverity::Blocked,
            },
            SwapStorageIssue {
                swap_id: None,
                key_class: StorageKeyClass::DocumentKey,
                reason: StorageIssueReason::MalformedKey,
                severity: StorageIssueSeverity::Warning,
            },
        ],
    });

    assert_eq!(
        serde_json::to_value(&event).unwrap(),
        json!({
            "channelName": "StorageDiagnostics",
            "event": {
                "documents": [{
                    "role": "swaps",
                    "file": "eigenwallet-browser-swaps-testnet-abc.automerge",
                    "bytes": 4_096,
                    "durable": false,
                    "unflushed_bytes": 128,
                    "last_flush_error": "QuotaExceededError",
                    "records": 12,
                    "changes": 10,
                    "ours_changes": 6,
                    "skipped_blobs": 1,
                    "heads": 2,
                    "missing_deps": 0,
                }],
                "restore_journal": { "type": "Committed", "content": { "bytes": 512 } },
                "swap_issues": [
                    {
                        "swap_id": swap_id.to_string(),
                        "key_class": "state_entry",
                        "reason": "invalid_state",
                        "severity": "blocked",
                    },
                    {
                        "swap_id": null,
                        "key_class": "document_key",
                        "reason": "malformed_key",
                        "severity": "warning",
                    },
                ],
            },
        })
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn a_restore_journal_status_is_tagged_with_its_variant() {
    let cases = [
        (RestoreJournalStatus::Empty, json!({ "type": "Empty" })),
        (
            RestoreJournalStatus::Staged { bytes: 40 },
            json!({ "type": "Staged", "content": { "bytes": 40 } }),
        ),
    ];

    for (status, expected) in cases {
        assert_eq!(serde_json::to_value(&status).unwrap(), expected);
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn a_withdrawal_is_read_with_an_amount_and_without_one() {
    let with_amount: Command = serde_json::from_value(json!({
        "cmd": "withdraw_bitcoin",
        "args": { "flow_id": "flow", "address": "tb1q", "amount_sats": 5000 },
    }))
    .unwrap();
    let whole_balance: Command = serde_json::from_value(json!({
        "cmd": "withdraw_bitcoin",
        "args": { "flow_id": "flow", "address": "tb1q" },
    }))
    .unwrap();

    assert!(matches!(
        with_amount,
        Command::WithdrawBitcoin {
            amount_sats: Some(5000),
            ..
        }
    ));
    assert!(matches!(
        whole_balance,
        Command::WithdrawBitcoin {
            amount_sats: None,
            ..
        }
    ));
    assert_eq!(whole_balance.name().to_string(), "withdraw_bitcoin");
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn the_answer_of_a_withdrawal_is_read_from_its_snake_case_name() {
    let command: Command = serde_json::from_value(json!({
        "cmd": "resolve_withdraw",
        "args": { "request_id": "ask", "accept": true },
    }))
    .unwrap();

    assert!(matches!(
        command,
        Command::ResolveWithdraw { accept: true, .. }
    ));
    assert_eq!(command.name(), CommandName::ResolveWithdraw);
    assert_eq!(command.name().to_string(), "resolve_withdraw");
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn a_withdrawal_step_has_the_shape_of_the_generated_bindings() {
    let details = BitcoinWithdrawDetails {
        txid: "aa".to_owned(),
        address: "tb1q".to_owned(),
        amount_sats: 5000,
        fee_sats: 300,
    };
    let details_json =
        json!({ "txid": "aa", "address": "tb1q", "amount_sats": 5000, "fee_sats": 300 });
    let cases = [
        (BitcoinWithdrawStep::Building, json!({ "type": "Building" })),
        (
            BitcoinWithdrawStep::Confirm {
                request_id: "request".to_owned(),
                details: details.clone(),
            },
            json!({
                "type": "Confirm",
                "content": {
                    "request_id": "request",
                    "details": details_json,
                },
            }),
        ),
        (
            BitcoinWithdrawStep::Published { details },
            json!({
                "type": "Published",
                "content": { "details": details_json },
            }),
        ),
        (
            BitcoinWithdrawStep::Discarded {
                reason: BitcoinWithdrawDiscardReason::TimedOut,
            },
            json!({ "type": "Discarded", "content": { "reason": "TimedOut" } }),
        ),
        (
            BitcoinWithdrawStep::Failed {
                error: "no".to_owned(),
                maybe_published: true,
            },
            json!({
                "type": "Failed",
                "content": { "error": "no", "maybe_published": true },
            }),
        ),
    ];

    for (step, expected) in cases {
        let event = EngineEvent::BitcoinWithdraw(BitcoinWithdrawRequest {
            flow_id: "flow".to_owned(),
            step,
        });

        assert_eq!(
            serde_json::to_value(&event).unwrap(),
            json!({
                "channelName": "BitcoinWithdraw",
                "event": { "flow_id": "flow", "step": expected },
            })
        );
    }
}
