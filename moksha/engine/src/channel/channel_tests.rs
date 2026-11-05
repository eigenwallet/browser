use super::{
    error_chain, resolve_captcha, BitcoinLockAmountEstimate, BitcoinLockEstimatePurpose,
    BlockedResumableSwap, CaptchaChallenge, CaptchaFinished, Command, CommandName, CommandRequest,
    ConfiguredSyncSummary, EngineEvent, PastSwap, PastSwapsPage, ReadyResumableSwap, ResumableSwap,
    SeedChoiceError, SeedPhrase, StorageIssueReason, StorageKeyClass, StorageWarning,
    SwapDriverKind, SwapDriverPhase, SwapDriverSnapshot, SwapDriverTransition,
    SwapDriverTransitionKind, SwapStartContext, SwapStartRequest, SwapStartStep, SwapTransaction,
    SwapTransactionKind, SyncChangeset, SyncLastConfirmation, SyncLocalState, SyncReplicaCoverage,
    SyncReplicaState, SyncReplicaTarget, SyncServerFailure, SyncServerFailureReason,
    SyncServerHealth, SyncServerSummary, SyncStartupCoverage, SyncStartupTargetState, SyncSummary,
    WalletOperationCompletion, WalletOperationKind, WalletOperationOutcome, WalletOperationStarted,
    WalletSetupChoice, WalletSetupResponse, WalletSetupRoute, WalletSetupStep, WalletTransaction,
    WalletTransactionConfirmation, WalletTransactionSwap, PENDING_CAPTCHAS,
};

const SEED: &str = "sensitive seed words must never be logged";

#[wasm_bindgen_test::wasm_bindgen_test]
fn captcha_messages_have_a_correlated_wire_shape() {
    let request = serde_json::from_value::<CommandRequest>(serde_json::json!({
        "request_id": "0ed86fc4-7ca7-4595-bbe7-e439641f5c8d",
        "command": {
            "cmd": "resolve_captcha",
            "args": {
                "request_id": "captcha-request",
                "token": "single-use-token"
            }
        }
    }))
    .expect("a CAPTCHA response should deserialize");
    let Command::ResolveCaptcha { request_id, token } = request.command else {
        panic!("the request should resolve a CAPTCHA")
    };
    assert_eq!(request_id, "captcha-request");
    assert_eq!(token.as_deref(), Some("single-use-token"));
    assert_eq!(
        serde_json::to_value(EngineEvent::CaptchaChallenge(CaptchaChallenge {
            request_id: "captcha-request".to_owned(),
            site_key: "site-key".to_owned(),
            timeout_secs: 120,
            required: true,
        }))
        .expect("the CAPTCHA challenge should serialize"),
        serde_json::json!({
            "channelName": "CaptchaChallenge",
            "event": {
                "request_id": "captcha-request",
                "site_key": "site-key",
                "timeout_secs": 120,
                "required": true
            }
        })
    );
    assert_eq!(
        serde_json::to_value(EngineEvent::CaptchaFinished(CaptchaFinished {
            request_id: "captcha-request".to_owned(),
            resolution: super::CaptchaResolution::Verified,
        }))
        .expect("the CAPTCHA result should serialize"),
        serde_json::json!({
            "channelName": "CaptchaFinished",
            "event": {
                "request_id": "captcha-request",
                "resolution": { "type": "Verified" }
            }
        })
    );
}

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
fn seed_bearing_setup_values_redact_the_seed_from_debug_output() {
    let values = [
        format!(
            "{:?}",
            WalletSetupStep::BackupSeed {
                seed: SEED.to_owned(),
                first_wallet_setup: true,
            }
        ),
        format!(
            "{:?}",
            WalletSetupResponse::Choice(WalletSetupChoice::ExistingSeed {
                seed: SEED.split_whitespace().map(str::to_owned).collect()
            })
        ),
        format!(
            "{:?}",
            EngineEvent::SeedPhrase(SeedPhrase {
                query_id: "seed-query".to_owned(),
                seed: SEED.to_owned(),
            })
        ),
    ];

    for value in values {
        assert!(value.contains("[REDACTED]"));
        assert!(!value.contains(SEED));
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
fn start_swap_context_serializes_only_what_it_holds() {
    assert_eq!(
        serde_json::to_value(SwapStartContext::default()).expect("serialize context"),
        serde_json::json!({})
    );
    assert_eq!(
        serde_json::to_value(SwapStartContext {
            website_origin: Some("https://site.example".to_owned()),
            bitcoin_refund_address: Some("tb1qexample".to_owned()),
        })
        .expect("serialize context"),
        serde_json::json!({
            "website_origin": "https://site.example",
            "bitcoin_refund_address": "tb1qexample",
        })
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn start_swap_refund_address_is_optional() {
    let start_swap = |bitcoin_refund_address: Option<&str>| {
        let mut args = serde_json::json!({
            "maker": ["/ip4/127.0.0.1/tcp/9939/ws"],
            "monero_nodes": ["https://node.example:18081"],
            "btc_sats": 1,
            "monero_receive_address": "address",
        });
        if let Some(address) = bitcoin_refund_address {
            args["bitcoin_refund_address"] = serde_json::Value::String(address.to_owned());
        }
        let command = serde_json::json!({ "cmd": "start_swap", "args": args });
        let Command::StartSwap {
            bitcoin_refund_address,
            ..
        } = serde_json::from_value::<Command>(command).expect("start_swap should parse")
        else {
            panic!("start_swap parsed as another command");
        };
        bitcoin_refund_address
    };

    assert_eq!(start_swap(None), None);
    assert_eq!(start_swap(Some("")), Some(String::new()));
    assert_eq!(
        start_swap(Some("tb1qexample")),
        Some("tb1qexample".to_owned())
    );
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

#[wasm_bindgen_test::wasm_bindgen_test]
fn cancellation_requires_a_swap_id_at_the_command_boundary() {
    let request = serde_json::from_value::<CommandRequest>(serde_json::json!({
        "request_id": "0ed86fc4-7ca7-4595-bbe7-e439641f5c8d",
        "command": {
            "cmd": "cancel_swap",
            "args": {
                "swap_id": "6c03d324-9666-4747-b8da-5aaea21c6df7",
                "disable_auto_resume": true
            },
        },
    }))
    .expect("an addressed cancellation should deserialize");
    let Command::CancelSwap {
        swap_id,
        disable_auto_resume,
    } = request.command
    else {
        panic!("the request should contain a cancellation");
    };

    assert_eq!(request.request_id, "0ed86fc4-7ca7-4595-bbe7-e439641f5c8d");
    assert_eq!(swap_id, "6c03d324-9666-4747-b8da-5aaea21c6df7");
    assert!(disable_auto_resume);
    assert!(serde_json::from_value::<CommandRequest>(serde_json::json!({
        "request_id": "0ed86fc4-7ca7-4595-bbe7-e439641f5c8d",
        "command": { "cmd": "cancel_swap", "args": {} },
    }))
    .is_err());
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn bitcoin_lock_estimate_has_a_correlated_money_safe_wire_shape() {
    let request = serde_json::from_value::<CommandRequest>(serde_json::json!({
        "request_id": "0ed86fc4-7ca7-4595-bbe7-e439641f5c8d",
        "command": {
            "cmd": "estimate_bitcoin_lock",
            "args": {
                "query_id": "amount-1",
                "purpose": "entered",
                "input": {
                    "type": "Entered",
                    "content": { "entered_sats": 100_000_000 }
                }
            }
        }
    }))
    .expect("a lock estimate request should deserialize");

    assert!(matches!(
        request.command,
        Command::EstimateBitcoinLock { .. }
    ));

    let event = EngineEvent::BitcoinLockAmountEstimate(BitcoinLockAmountEstimate {
        query_id: "amount-1".to_owned(),
        purpose: BitcoinLockEstimatePurpose::Entered,
        entered_sats: 100_000_000,
        lock_sats: 99_999_000,
        fee_sats: 1_000,
        apollo_fee_sats: None,
    });
    assert_eq!(
        serde_json::to_value(event).expect("the lock estimate should serialize"),
        serde_json::json!({
            "channelName": "BitcoinLockAmountEstimate",
            "event": {
                "query_id": "amount-1",
                "purpose": "entered",
                "entered_sats": 100_000_000,
                "lock_sats": 99_999_000,
                "fee_sats": 1_000
            }
        })
    );

    let with_backup = EngineEvent::BitcoinLockAmountEstimate(BitcoinLockAmountEstimate {
        query_id: "amount-2".to_owned(),
        purpose: BitcoinLockEstimatePurpose::Entered,
        entered_sats: 100_000_000,
        lock_sats: 99_997_406,
        fee_sats: 2_594,
        apollo_fee_sats: Some(1_594),
    });
    assert_eq!(
        serde_json::to_value(with_backup).expect("the lock estimate should serialize")["event"]
            ["apollo_fee_sats"],
        serde_json::json!(1_594)
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn released_progress_wire_distinguishes_retry_from_terminal_release() {
    let retry = swap_bob::progress::TauriSwapProgressEvent::retrying(43_000);
    let terminal = swap_bob::progress::TauriSwapProgressEvent::Released;

    assert_eq!(
        serde_json::to_value(retry).expect("serialize retry release"),
        serde_json::json!({
            "type": "Released",
            "content": { "next_auto_resume_at_unix_ms": 43_000 },
        })
    );
    assert_eq!(
        serde_json::to_value(terminal).expect("serialize terminal release"),
        serde_json::json!({
            "type": "Released",
            "content": { "next_auto_resume_at_unix_ms": null },
        })
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn driver_snapshots_and_transitions_keep_their_identity_on_the_wire() {
    let snapshot = EngineEvent::SwapDrivers(vec![SwapDriverSnapshot {
        swap_id: "6c03d324-9666-4747-b8da-5aaea21c6df7".to_owned(),
        kind: SwapDriverKind::Start,
        flow_id: Some("b47ad1ea-d3d4-492e-8113-3329bc3bfa21".to_owned()),
        phase: SwapDriverPhase::Running,
    }]);
    let transition = EngineEvent::SwapDriverTransition(SwapDriverTransition {
        swap_id: "6c03d324-9666-4747-b8da-5aaea21c6df7".to_owned(),
        kind: SwapDriverKind::Start,
        flow_id: Some("b47ad1ea-d3d4-492e-8113-3329bc3bfa21".to_owned()),
        transition: SwapDriverTransitionKind::Stopping,
    });

    assert_eq!(
        serde_json::to_value(snapshot).expect("the snapshot should serialize"),
        serde_json::json!({
            "channelName": "SwapDrivers",
            "event": [{
                "swap_id": "6c03d324-9666-4747-b8da-5aaea21c6df7",
                "kind": "start",
                "flow_id": "b47ad1ea-d3d4-492e-8113-3329bc3bfa21",
                "phase": "running",
            }],
        }),
    );
    assert_eq!(
        serde_json::to_value(transition).expect("the transition should serialize"),
        serde_json::json!({
            "channelName": "SwapDriverTransition",
            "event": {
                "swap_id": "6c03d324-9666-4747-b8da-5aaea21c6df7",
                "kind": "start",
                "flow_id": "b47ad1ea-d3d4-492e-8113-3329bc3bfa21",
                "transition": { "type": "Stopping" },
            },
        }),
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn a_start_flow_carries_its_driver_identity_on_the_wire() {
    let starting = EngineEvent::SwapStart(SwapStartRequest {
        flow_id: "b47ad1ea-d3d4-492e-8113-3329bc3bfa21".to_owned(),
        request_id: None,
        step: SwapStartStep::Starting {
            swap_id: "6c03d324-9666-4747-b8da-5aaea21c6df7".to_owned(),
        },
        answered: false,
    });

    assert_eq!(
        serde_json::to_value(starting).expect("the initial start flow should serialize"),
        serde_json::json!({
            "channelName": "SwapStart",
            "event": {
                "flow_id": "b47ad1ea-d3d4-492e-8113-3329bc3bfa21",
                "request_id": null,
                "step": {
                    "type": "Starting",
                    "content": {
                        "swap_id": "6c03d324-9666-4747-b8da-5aaea21c6df7",
                    },
                },
                "answered": false,
            },
        }),
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn task_lifecycle_and_error_chains_are_explicit_on_the_wire() {
    let failure = anyhow::anyhow!("storage unavailable")
        .context("Failed to open the wallet")
        .context("Wallet setup failed");
    let driver = |transition| {
        EngineEvent::SwapDriverTransition(SwapDriverTransition {
            swap_id: "6c03d324-9666-4747-b8da-5aaea21c6df7".to_owned(),
            kind: SwapDriverKind::Resume,
            flow_id: None,
            transition,
        })
    };
    let events = [
        driver(SwapDriverTransitionKind::Completed),
        driver(SwapDriverTransitionKind::Cancelled),
        driver(SwapDriverTransitionKind::Failed {
            error: error_chain(&failure),
        }),
        EngineEvent::WalletOperationStarted(WalletOperationStarted {
            operation: WalletOperationKind::Setup,
        }),
        EngineEvent::WalletOperationFinished(WalletOperationCompletion {
            operation: WalletOperationKind::Setup,
            outcome: WalletOperationOutcome::Completed,
        }),
        EngineEvent::WalletOperationFinished(WalletOperationCompletion {
            operation: WalletOperationKind::Sync,
            outcome: WalletOperationOutcome::Failed {
                error: error_chain(&failure),
            },
        }),
    ];
    let values = events
        .into_iter()
        .map(|event| serde_json::to_value(event).expect("the terminal event should serialize"))
        .collect::<Vec<_>>();

    assert_eq!(
        values[0]["event"]["transition"],
        serde_json::json!({ "type": "Completed" })
    );
    assert_eq!(
        values[1]["event"]["transition"],
        serde_json::json!({ "type": "Cancelled" })
    );
    assert_eq!(
        values[2]["event"]["transition"],
        serde_json::json!({
            "type": "Failed",
            "content": {
                "error": "Wallet setup failed: Failed to open the wallet: storage unavailable",
            },
        })
    );
    assert_eq!(
        values[3],
        serde_json::json!({
            "channelName": "WalletOperationStarted",
            "event": { "operation": "setup" },
        })
    );
    assert_eq!(
        values[4],
        serde_json::json!({
            "channelName": "WalletOperationFinished",
            "event": {
                "operation": "setup",
                "outcome": { "type": "Completed" },
            },
        })
    );
    assert_eq!(
        values[5]["event"]["outcome"],
        serde_json::json!({
            "type": "Failed",
            "content": {
                "error": "Wallet setup failed: Failed to open the wallet: storage unavailable",
            },
        })
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn acted_on_channel_values_have_wire_discriminants() {
    let command = EngineEvent::CommandDone {
        request_id: "0ed86fc4-7ca7-4595-bbe7-e439641f5c8d".to_owned(),
        command: CommandName::StartSwap,
        error: Some("The swap did not get going".to_owned()),
    };
    let chooser = WalletSetupStep::SeedDetails {
        route: WalletSetupRoute::Existing,
        error: Some(SeedChoiceError::InvalidSeedPhrase {
            message: "That is not a valid BIP39 seed phrase".to_owned(),
        }),
        wallets: Vec::new(),
    };

    assert_eq!(
        serde_json::to_value(command).expect("the command event should serialize"),
        serde_json::json!({
            "channelName": "CommandDone",
            "event": {
                "request_id": "0ed86fc4-7ca7-4595-bbe7-e439641f5c8d",
                "command": "start_swap",
                "error": "The swap did not get going",
            },
        }),
    );
    assert_eq!(
        serde_json::to_value(chooser).expect("the chooser should serialize"),
        serde_json::json!({
            "type": "SeedDetails",
            "content": {
                "route": "existing",
                "error": {
                    "type": "InvalidSeedPhrase",
                    "content": {
                        "message": "That is not a valid BIP39 seed phrase",
                    },
                },
                "wallets": [],
            },
        }),
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn storage_and_sync_decisions_have_stable_redacted_wire_shapes() {
    let resumable = EngineEvent::ResumableSwaps(vec![
        ResumableSwap::Ready(ReadyResumableSwap {
            swap_id: "6c03d324-9666-4747-b8da-5aaea21c6df7".to_owned(),
            btc_amount: 42,
            xmr_amount: 84,
            btc_lock_fee: 2,
            cancel_timelock: 20,
            punish_timelock: 40,
            state_name: "started".to_owned(),
            updated_at: "now".to_owned(),
            warnings: vec![StorageWarning {
                key_class: StorageKeyClass::MakerPeer,
                reason: StorageIssueReason::ConcurrentValues,
            }],
        }),
        ResumableSwap::Blocked(BlockedResumableSwap {
            swap_id: None,
            key_class: StorageKeyClass::DocumentKey,
            reason: StorageIssueReason::MalformedKey,
        }),
    ]);
    assert_eq!(
        serde_json::to_value(resumable).expect("the resumable event should serialize"),
        serde_json::json!({
            "channelName": "ResumableSwaps",
            "event": [
                {
                    "type": "Ready",
                    "content": {
                        "swap_id": "6c03d324-9666-4747-b8da-5aaea21c6df7",
                        "btc_amount": 42,
                        "xmr_amount": 84,
                        "btc_lock_fee": 2,
                        "cancel_timelock": 20,
                        "punish_timelock": 40,
                        "state_name": "started",
                        "updated_at": "now",
                        "warnings": [{
                            "key_class": "maker_peer",
                            "reason": "concurrent_values",
                        }],
                    },
                },
                {
                    "type": "Blocked",
                    "content": {
                        "swap_id": null,
                        "key_class": "document_key",
                        "reason": "malformed_key",
                    },
                },
            ],
        })
    );

    let past = EngineEvent::PastSwaps(PastSwapsPage {
        swaps: vec![PastSwap {
            swap_id: "6c03d324-9666-4747-b8da-5aaea21c6df7".to_owned(),
            btc_amount: 42,
            xmr_amount: 84,
            state_name: "xmr is redeemed".to_owned(),
            finished_at_micros: 1_786_207_822_978_000,
            transactions: vec![SwapTransaction {
                kind: SwapTransactionKind::BitcoinLock,
                txid: "ab".repeat(32),
            }],
        }],
        offset: 0,
        next_offset: Some(10),
    });
    assert_eq!(
        serde_json::to_value(past).expect("the past-swaps event should serialize"),
        serde_json::json!({
            "channelName": "PastSwaps",
            "event": {
                "swaps": [{
                    "swap_id": "6c03d324-9666-4747-b8da-5aaea21c6df7",
                    "btc_amount": 42,
                    "xmr_amount": 84,
                    "state_name": "xmr is redeemed",
                    "finished_at_micros": 1_786_207_822_978_000_i64,
                    "transactions": [{
                        "kind": "BitcoinLock",
                        "txid": "ab".repeat(32),
                    }],
                }],
                "offset": 0,
                "next_offset": 10,
            },
        })
    );

    let transactions = EngineEvent::WalletTransactions(vec![
        WalletTransaction {
            txid: "cd".repeat(32),
            received_sats: 0,
            sent_sats: 1_000,
            fee_sats: Some(200),
            confirmation: WalletTransactionConfirmation::Confirmed {
                height: 7,
                time: 1_786_207_822,
            },
            address: None,
            swap: Some(WalletTransactionSwap {
                swap_id: "6c03d324-9666-4747-b8da-5aaea21c6df7".to_owned(),
                kind: SwapTransactionKind::BitcoinLock,
                btc_amount: 800,
                xmr_amount: 84,
                state_name: "btc is locked".to_owned(),
                finished_at_micros: None,
                transactions: Vec::new(),
            }),
        },
        WalletTransaction {
            txid: "ef".repeat(32),
            received_sats: 5_000,
            sent_sats: 0,
            fee_sats: None,
            confirmation: WalletTransactionConfirmation::Unconfirmed { last_seen: None },
            address: Some("tb1qexample".to_owned()),
            swap: None,
        },
    ]);
    assert_eq!(
        serde_json::to_value(transactions).expect("the wallet transactions should serialize"),
        serde_json::json!({
            "channelName": "WalletTransactions",
            "event": [
                {
                    "txid": "cd".repeat(32),
                    "received_sats": 0,
                    "sent_sats": 1_000,
                    "fee_sats": 200,
                    "confirmation": {
                        "type": "Confirmed",
                        "content": { "height": 7, "time": 1_786_207_822 },
                    },
                    "swap": {
                        "swap_id": "6c03d324-9666-4747-b8da-5aaea21c6df7",
                        "kind": "BitcoinLock",
                        "btc_amount": 800,
                        "xmr_amount": 84,
                        "state_name": "btc is locked",
                        "transactions": [],
                    },
                },
                {
                    "txid": "ef".repeat(32),
                    "received_sats": 5_000,
                    "sent_sats": 0,
                    "confirmation": { "type": "Unconfirmed", "content": {} },
                    "address": "tb1qexample",
                },
            ],
        })
    );

    let summary = EngineEvent::SyncSummary(SyncSummary::Configured(ConfiguredSyncSummary {
        servers: vec![
            SyncServerSummary {
                whitelist_pending: false,
                quota_exceeded: false,
                server_id: "server-unavailable".to_owned(),
                url: "https://unavailable.example".to_owned(),
                health: SyncServerHealth::Unavailable {
                    failure: SyncServerFailure {
                        reason: SyncServerFailureReason::Timeout,
                        message: "request timed out".to_owned(),
                    },
                    retry_attempt: 2,
                    retry_in_ms: 1_500,
                    last_confirmation: SyncLastConfirmation::At { confirmed_at_ms: 5 },
                },
                startup: SyncStartupTargetState::Unconfirmed,
            },
            SyncServerSummary {
                whitelist_pending: false,
                quota_exceeded: false,
                server_id: "server-untrusted".to_owned(),
                url: "https://untrusted.example".to_owned(),
                health: SyncServerHealth::Untrusted {
                    failure: SyncServerFailure {
                        reason: SyncServerFailureReason::Integrity,
                        message: "body hash did not match".to_owned(),
                    },
                    last_confirmation: SyncLastConfirmation::Never,
                },
                startup: SyncStartupTargetState::Unconfirmed,
            },
        ],
        startup: SyncStartupCoverage {
            confirmed_targets: 0,
            configured_targets: 2,
            missing_targets: 0,
            unconfirmed_targets: 2,
        },
        rows: vec![
            SyncChangeset {
                blob_id: "all-confirmed".to_owned(),
                created_at_ms: 7,
                encrypted_size_bytes: 42,
                local: SyncLocalState::Applied {
                    authored_here: true,
                    received_remotely: false,
                },
                replicas: SyncReplicaCoverage {
                    confirmed_targets: 2,
                    configured_targets: 2,
                    missing_targets: 0,
                    uploading_targets: 0,
                    unconfirmed_targets: 0,
                },
                servers: vec![SyncReplicaTarget {
                    server_id: "server-a".to_owned(),
                    state: SyncReplicaState::Present {
                        server_created_at_ms: 6,
                        confirmed_at_ms: 8,
                    },
                }],
            },
            SyncChangeset {
                blob_id: "one-missing".to_owned(),
                created_at_ms: 8,
                encrypted_size_bytes: 43,
                local: SyncLocalState::Applied {
                    authored_here: true,
                    received_remotely: false,
                },
                replicas: SyncReplicaCoverage {
                    confirmed_targets: 1,
                    configured_targets: 2,
                    missing_targets: 1,
                    uploading_targets: 0,
                    unconfirmed_targets: 0,
                },
                servers: vec![SyncReplicaTarget {
                    server_id: "server-b".to_owned(),
                    state: SyncReplicaState::Missing,
                }],
            },
            SyncChangeset {
                blob_id: "one-uploading".to_owned(),
                created_at_ms: 9,
                encrypted_size_bytes: 44,
                local: SyncLocalState::Applied {
                    authored_here: true,
                    received_remotely: false,
                },
                replicas: SyncReplicaCoverage {
                    confirmed_targets: 1,
                    configured_targets: 2,
                    missing_targets: 0,
                    uploading_targets: 1,
                    unconfirmed_targets: 0,
                },
                servers: vec![SyncReplicaTarget {
                    server_id: "server-b".to_owned(),
                    state: SyncReplicaState::Uploading,
                }],
            },
            SyncChangeset {
                blob_id: "one-unavailable".to_owned(),
                created_at_ms: 10,
                encrypted_size_bytes: 45,
                local: SyncLocalState::Applied {
                    authored_here: true,
                    received_remotely: false,
                },
                replicas: SyncReplicaCoverage {
                    confirmed_targets: 1,
                    configured_targets: 2,
                    missing_targets: 0,
                    uploading_targets: 0,
                    unconfirmed_targets: 1,
                },
                servers: vec![SyncReplicaTarget {
                    server_id: "server-unavailable".to_owned(),
                    state: SyncReplicaState::Unavailable,
                }],
            },
            SyncChangeset {
                blob_id: "one-untrusted".to_owned(),
                created_at_ms: 11,
                encrypted_size_bytes: 46,
                local: SyncLocalState::Applied {
                    authored_here: true,
                    received_remotely: false,
                },
                replicas: SyncReplicaCoverage {
                    confirmed_targets: 1,
                    configured_targets: 2,
                    missing_targets: 0,
                    uploading_targets: 0,
                    unconfirmed_targets: 1,
                },
                servers: vec![SyncReplicaTarget {
                    server_id: "server-untrusted".to_owned(),
                    state: SyncReplicaState::Untrusted,
                }],
            },
            SyncChangeset {
                blob_id: "remote-only".to_owned(),
                created_at_ms: 12,
                encrypted_size_bytes: 47,
                local: SyncLocalState::Missing { source_count: 2 },
                replicas: SyncReplicaCoverage {
                    confirmed_targets: 2,
                    configured_targets: 2,
                    missing_targets: 0,
                    uploading_targets: 0,
                    unconfirmed_targets: 0,
                },
                servers: vec![],
            },
            SyncChangeset {
                blob_id: "downloaded-awaiting-replication".to_owned(),
                created_at_ms: 13,
                encrypted_size_bytes: 48,
                local: SyncLocalState::Applied {
                    authored_here: false,
                    received_remotely: true,
                },
                replicas: SyncReplicaCoverage {
                    confirmed_targets: 1,
                    configured_targets: 2,
                    missing_targets: 1,
                    uploading_targets: 0,
                    unconfirmed_targets: 0,
                },
                servers: vec![],
            },
        ],
    }));
    let summary = serde_json::to_value(summary).expect("the sync summary should serialize");
    assert_eq!(summary["channelName"], "SyncSummary");
    assert_eq!(summary["event"]["type"], "Configured");
    assert_eq!(
        summary["event"]["content"]["startup"],
        serde_json::json!({
            "confirmed_targets": 0,
            "configured_targets": 2,
            "missing_targets": 0,
            "unconfirmed_targets": 2,
        })
    );
    let rows = &summary["event"]["content"]["rows"];
    assert_eq!(rows[0]["replicas"]["confirmed_targets"], 2);
    assert_eq!(rows[1]["servers"][0]["state"]["type"], "Missing");
    assert_eq!(rows[2]["servers"][0]["state"]["type"], "Uploading");
    assert_eq!(rows[3]["servers"][0]["state"]["type"], "Unavailable");
    assert_eq!(rows[4]["servers"][0]["state"]["type"], "Untrusted");
    assert_eq!(rows[5]["local"]["content"]["source_count"], 2);
    assert_eq!(rows[6]["local"]["content"]["received_remotely"], true);
    assert_eq!(rows[6]["replicas"]["missing_targets"], 1);
    assert_eq!(
        summary["event"]["content"]["servers"][0]["health"]["content"]["failure"]["reason"]["type"],
        "Timeout"
    );
    assert_eq!(
        summary["event"]["content"]["servers"][1]["health"]["content"]["failure"]["reason"]["type"],
        "Integrity"
    );

    let failure = EngineEvent::SyncSummary(SyncSummary::Failed {
        error: "Could not upload wallet changes: offline".to_owned(),
    });
    assert_eq!(
        serde_json::to_value(failure).expect("the sync failure should serialize"),
        serde_json::json!({
            "channelName": "SyncSummary",
            "event": {
                "type": "Failed",
                "content": {
                    "error": "Could not upload wallet changes: offline",
                },
            },
        })
    );

    assert_eq!(
        serde_json::to_value(EngineEvent::SyncSummary(SyncSummary::Checking))
            .expect("the initial sync state should serialize"),
        serde_json::json!({
            "channelName": "SyncSummary",
            "event": { "type": "Checking" },
        })
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn maker_network_events_keep_the_peer_id_on_the_wire() {
    let connection = EngineEvent::PeerConnection {
        peer_id: "maker-peer".to_owned(),
        change: swap_p2p::observe::ConnectionChange::Connection(
            swap_p2p::observe::ConnectionStatus::Connected,
        ),
    };
    let quote = EngineEvent::MakerQuote {
        peer_id: "maker-peer".to_owned(),
        quote: swap_p2p::protocols::quote::BidQuote::ZERO,
    };
    let redial = EngineEvent::PeerRedialScheduled {
        peer_id: "maker-peer".to_owned(),
        next_dial_in_ms: 4_000.0,
    };

    assert_eq!(
        serde_json::to_value(connection).expect("the connection event should serialize"),
        serde_json::json!({
            "channelName": "PeerConnection",
            "event": {
                "peer_id": "maker-peer",
                "change": {
                    "type": "Connection",
                    "content": "Connected",
                },
            },
        }),
    );
    assert_eq!(
        serde_json::to_value(quote).expect("the quote event should serialize")["event"]["peer_id"],
        "maker-peer",
    );
    assert_eq!(
        serde_json::to_value(redial).expect("the redial event should serialize"),
        serde_json::json!({
            "channelName": "PeerRedialScheduled",
            "event": {
                "peer_id": "maker-peer",
                "next_dial_in_ms": 4_000.0,
            },
        }),
    );
}
