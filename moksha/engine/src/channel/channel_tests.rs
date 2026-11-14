use super::{
    resolve_captcha, Command, EngineEvent, SeedPhrase, WalletBackupExport, WalletSetupChoice,
    WalletSetupResponse, WalletSetupStep, PENDING_CAPTCHAS,
};

const SEED: &str = "sensitive seed words must never be logged";

#[wasm_bindgen_test::wasm_bindgen_test]
fn late_captcha_responses_are_harmless() {
    let request_id = "expired-captcha";
    let answer = PENDING_CAPTCHAS.with(|pending| pending.park(request_id.to_owned()));
    drop(answer);

    assert!(resolve_captcha(request_id, Some("late-token".to_owned())).is_ok());
    assert!(resolve_captcha(request_id, Some("duplicate-token".to_owned())).is_ok());
    assert!(PENDING_CAPTCHAS.with(|pending| pending.finish(request_id)));
    assert!(!PENDING_CAPTCHAS.with(|pending| pending.finish(request_id)));
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn sensitive_values_are_redacted_from_debug_output() {
    let values = [
        (
            format!(
                "{:?}",
                WalletSetupStep::BackupSeed {
                    seed: SEED.to_owned(),
                    first_wallet_setup: true,
                }
            ),
            SEED,
        ),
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
fn command_boundary_rejects_invalid_network_addresses() {
    let invalid_node = serde_json::json!({
        "cmd": "start_swap",
        "args": {
            "maker": ["/ip4/127.0.0.1/tcp/9939/ws"],
            "monero_nodes": ["not a URL"],
            "btc_sats": 1,
            "monero_receive_address": "address",
        },
    });
    let invalid_maker = serde_json::json!({
        "cmd": "subscribe_maker",
        "args": { "maker": ["not a multiaddr"] },
    });

    assert!(serde_json::from_value::<Command>(invalid_node).is_err());
    assert!(serde_json::from_value::<Command>(invalid_maker).is_err());
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn a_resume_accepts_the_monero_nodes_a_start_rejects() {
    let nodes = serde_json::json!(["node.example:18089", "ftp://node.example:18089"]);
    let resume = serde_json::json!({
        "cmd": "resume_swap",
        "args": {
            "swap_id": "9b4b0d6a-3a3e-4a9f-8f1e-6a3b8d0f7c11",
            "monero_nodes": nodes,
        },
    });
    let resume_all = serde_json::json!({
        "cmd": "resume_all_swaps",
        "args": { "monero_nodes": nodes },
    });
    let start = serde_json::json!({
        "cmd": "start_swap",
        "args": {
            "maker": ["/ip4/127.0.0.1/tcp/9939/ws"],
            "monero_nodes": nodes,
            "btc_sats": 1,
            "monero_receive_address": "address",
        },
    });

    serde_json::from_value::<Command>(resume).expect("a resume carries the node list unparsed");
    serde_json::from_value::<Command>(resume_all)
        .expect("a startup resume carries the node list unparsed");
    assert!(serde_json::from_value::<Command>(start).is_err());
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn setup_wallet_canonicalizes_and_validates_sync_server_urls() {
    let setup = |sync_servers: serde_json::Value| {
        serde_json::json!({
            "cmd": "setup_wallet",
            "args": {
                "esplora_urls": ["https://esplora.example/api"],
                "sync_servers": sync_servers,
                "network": "testnet",
                "monero_double_spend_safe_confirmations": 5,
            },
        })
    };
    let command = serde_json::from_value::<Command>(setup(serde_json::json!([
        " HTTPS://EXAMPLE.COM:443/base/// ",
        "http://backup.example:8080/root/",
    ])))
    .expect("valid sync server URLs should deserialize");
    let Command::SetupWallet { sync_servers, .. } = command else {
        panic!("the command should set up a wallet")
    };
    assert_eq!(
        sync_servers.into_urls(),
        [
            "https://example.com/base".to_owned(),
            "http://backup.example:8080/root".to_owned(),
        ]
    );
    assert!(serde_json::from_value::<Command>(setup(serde_json::json!([]))).is_ok());
    let Ok(Command::SetupWallet {
        remembered_wallet: None,
        ..
    }) = serde_json::from_value::<Command>(setup(serde_json::json!([])))
    else {
        panic!("setup without a remembered wallet should name none")
    };
    let mut reopen = setup(serde_json::json!([]));
    reopen["args"]["remembered_wallet"] = serde_json::json!("fingerprint");
    let Ok(Command::SetupWallet {
        remembered_wallet: Some(id),
        ..
    }) = serde_json::from_value::<Command>(reopen)
    else {
        panic!("a reopen should name its remembered wallet")
    };
    assert_eq!(id, "fingerprint");

    for invalid in [
        serde_json::json!(["ftp://example.com"]),
        serde_json::json!(["https://user@example.com"]),
        serde_json::json!(["https://:password@example.com"]),
        serde_json::json!(["https://@example.com"]),
        serde_json::json!(["https://example.com?tenant=one"]),
        serde_json::json!(["https://example.com#replica"]),
        serde_json::json!(["https://example.com", "https://EXAMPLE.COM/"]),
    ] {
        let description = invalid.to_string();
        assert!(
            serde_json::from_value::<Command>(setup(invalid)).is_err(),
            "accepted invalid sync server URLs: {description}"
        );
    }
}
