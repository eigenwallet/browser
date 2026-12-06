use super::{
    backup_flow_transition, backup_transition, initial_flow_transition, introduction_transition,
    seed_details_transition, seed_for, seed_resolution_transition, seed_route_transition,
    SeedResolution, SetupFlow,
};
use crate::seeds::RememberedSeed;
use bitcoin::Network;
use moksha_bitcoin_wallet::SeedOrigin;
use moksha_protocol::{SeedChoiceError, WalletSetupChoice, WalletSetupResponse, WalletSetupRoute};

#[wasm_bindgen_test::wasm_bindgen_test]
async fn an_invalid_phrase_is_a_typed_rejection_with_its_context() {
    let mut unknown_word = ["abandon"; 12].map(str::to_owned).to_vec();
    unknown_word[2] = "abandn".to_owned();
    let cases = [
        (
            ["not", "a", "seed", "phrase"].map(str::to_owned).to_vec(),
            "",
        ),
        (unknown_word, "Word 3 "),
    ];
    for (seed, expected) in cases {
        let resolution = seed_for(Network::Testnet, WalletSetupChoice::ExistingSeed { seed })
            .await
            .expect("invalid user input is an answer, not an engine failure");

        let SeedResolution::Rejected(SeedChoiceError::InvalidSeedPhrase { message }) = resolution
        else {
            panic!("an invalid phrase must return the chooser's typed rejection")
        };

        assert!(
            message.starts_with("That is not a valid BIP39 seed phrase:"),
            "the original contextual message must survive: {message}",
        );
        assert!(message.contains(expected), "{message}");
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn reopening_a_named_wallet_opens_it_or_asks_without_generating_a_seed() {
    let remembered = [
        RememberedSeed {
            id: "other".to_owned(),
            created_at_ms: 1.0,
        },
        RememberedSeed {
            id: "remembered".to_owned(),
            created_at_ms: 2.0,
        },
    ];
    assert!(matches!(
        initial_flow_transition(&[], None),
        SetupFlow::ChooseSeed
    ));
    assert!(matches!(
        initial_flow_transition(&remembered, None),
        SetupFlow::SeedDetails(WalletSetupRoute::Open, None)
    ));
    assert!(matches!(
        initial_flow_transition(&remembered, Some("remembered")),
        SetupFlow::OpenWallet(WalletSetupChoice::StoredSeed { id }) if id == "remembered"
    ));
    assert!(matches!(
        initial_flow_transition(&remembered, Some("forgotten")),
        SetupFlow::ChooseSeed
    ));
    assert!(matches!(
        initial_flow_transition(&[], Some("forgotten")),
        SetupFlow::ChooseSeed
    ));
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn setup_navigation_walks_every_forward_and_back_transition() {
    assert!(matches!(
        introduction_transition(WalletSetupResponse::Continue),
        Ok(SetupFlow::ChooseSeed)
    ));
    assert!(matches!(
        seed_route_transition(WalletSetupResponse::Back),
        Ok(SetupFlow::Introduction)
    ));
    assert!(matches!(
        seed_details_transition(WalletSetupRoute::Open, WalletSetupResponse::Restart),
        Ok(SetupFlow::Introduction)
    ));

    let choices = [
        (
            WalletSetupRoute::Open,
            WalletSetupChoice::StoredSeed {
                id: "remembered".to_owned(),
            },
        ),
        (
            WalletSetupRoute::Open,
            WalletSetupChoice::ForgetSeed {
                id: "forgotten".to_owned(),
            },
        ),
        (WalletSetupRoute::New, WalletSetupChoice::NewSeed),
        (
            WalletSetupRoute::Existing,
            WalletSetupChoice::ExistingSeed { seed: Vec::new() },
        ),
        (
            WalletSetupRoute::Backup,
            WalletSetupChoice::Backup {
                archive: Vec::new(),
            },
        ),
    ];
    for (route, choice) in choices {
        assert!(matches!(
            seed_route_transition(WalletSetupResponse::Route(route)),
            Ok(SetupFlow::SeedDetails(actual, None)) if actual == route
        ));
        assert!(matches!(
            seed_details_transition(route, WalletSetupResponse::Back),
            Ok(SetupFlow::ChooseSeed)
        ));
        assert!(matches!(
            seed_details_transition(route, WalletSetupResponse::Choice(choice)),
            Ok(SetupFlow::OpenWallet(_))
        ));
    }

    assert!(backup_transition(WalletSetupResponse::BackupConfirmed(true)).expect("confirmed"));
    assert!(!backup_transition(WalletSetupResponse::BackupConfirmed(false)).expect("declined"));

    let mnemonic: bip39::Mnemonic =
        "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
            .parse()
            .expect("valid mnemonic");
    type ExpectedStep = fn(&SetupFlow) -> bool;
    let resolutions: [(SeedResolution, ExpectedStep); 5] = [
        (SeedResolution::Generated(mnemonic.clone()), |flow| {
            matches!(flow, SetupFlow::BackupSeed(_))
        }),
        (SeedResolution::Provided(mnemonic.clone()), |flow| {
            matches!(flow, SetupFlow::Finish(_, SeedOrigin::Provided))
        }),
        (SeedResolution::Nothing, |flow| {
            matches!(flow, SetupFlow::ChooseSeed)
        }),
        (
            SeedResolution::Rejected(SeedChoiceError::InvalidSeedPhrase {
                message: "invalid".to_owned(),
            }),
            |flow| {
                matches!(
                    flow,
                    SetupFlow::SeedDetails(
                        WalletSetupRoute::Existing,
                        Some(SeedChoiceError::InvalidSeedPhrase { .. })
                    )
                )
            },
        ),
        (
            SeedResolution::Rejected(SeedChoiceError::InvalidBackup {
                message: "invalid".to_owned(),
            }),
            |flow| {
                matches!(
                    flow,
                    SetupFlow::SeedDetails(
                        WalletSetupRoute::Backup,
                        Some(SeedChoiceError::InvalidBackup { .. })
                    )
                )
            },
        ),
    ];
    for (resolution, expected) in resolutions {
        assert!(expected(&seed_resolution_transition(resolution)));
    }

    assert!(matches!(
        backup_flow_transition(mnemonic.clone(), true),
        SetupFlow::Finish(_, SeedOrigin::Generated)
    ));
    assert!(matches!(
        backup_flow_transition(mnemonic, false),
        SetupFlow::ChooseSeed
    ));
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn setup_navigation_rejects_answers_for_the_wrong_step_or_route() {
    assert!(introduction_transition(WalletSetupResponse::Restart).is_err());
    assert!(seed_route_transition(WalletSetupResponse::Restart).is_err());
    assert!(seed_details_transition(WalletSetupRoute::New, WalletSetupResponse::Restart,).is_err());
    assert!(
        seed_details_transition(WalletSetupRoute::Existing, WalletSetupResponse::Restart,).is_err()
    );
    assert!(backup_transition(WalletSetupResponse::Restart).is_err());
    assert!(introduction_transition(WalletSetupResponse::Back).is_err());
    assert!(seed_route_transition(WalletSetupResponse::Continue).is_err());
    assert!(seed_details_transition(
        WalletSetupRoute::New,
        WalletSetupResponse::Choice(WalletSetupChoice::ExistingSeed { seed: Vec::new() }),
    )
    .is_err());
    assert!(seed_details_transition(
        WalletSetupRoute::Existing,
        WalletSetupResponse::Route(WalletSetupRoute::New),
    )
    .is_err());
    assert!(backup_transition(WalletSetupResponse::Continue).is_err());
}
