use super::{
    backup_flow_transition, backup_transition, initial_flow_transition, introduction_transition,
    seed_details_transition, seed_for, seed_resolution_transition, seed_route_transition,
    SeedResolution, SetupFlow,
};
use crate::channel::{SeedChoiceError, WalletSetupChoice, WalletSetupResponse, WalletSetupRoute};
use crate::seeds::RememberedWallet;
use bdk_wallet::bitcoin::Network;

#[wasm_bindgen_test::wasm_bindgen_test]
async fn an_invalid_phrase_is_a_typed_rejection() {
    let resolution = seed_for(
        Network::Testnet,
        WalletSetupChoice::ExistingSeed {
            seed: ["not", "a", "seed", "phrase"].map(str::to_owned).to_vec(),
        },
    )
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
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn an_unknown_word_is_named_by_its_position_from_one() {
    let mut seed = ["abandon"; 12].map(str::to_owned).to_vec();
    seed[2] = "abandn".to_owned();
    let resolution = seed_for(Network::Testnet, WalletSetupChoice::ExistingSeed { seed })
        .await
        .expect("invalid user input is an answer, not an engine failure");

    let SeedResolution::Rejected(SeedChoiceError::InvalidSeedPhrase { message }) = resolution
    else {
        panic!("an unknown word must return the chooser's typed rejection")
    };

    assert!(message.contains("Word 3 "), "{message}");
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

    for route in [
        WalletSetupRoute::Open,
        WalletSetupRoute::New,
        WalletSetupRoute::Existing,
    ] {
        assert!(matches!(
            seed_route_transition(WalletSetupResponse::Route(route)),
            Ok(SetupFlow::SeedDetails(actual, None)) if actual == route
        ));
        assert!(matches!(
            seed_details_transition(route, WalletSetupResponse::Back),
            Ok(SetupFlow::ChooseSeed)
        ));
    }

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
    ];
    for (route, choice) in choices {
        assert!(matches!(
            seed_details_transition(route, WalletSetupResponse::Choice(choice)),
            Ok(SetupFlow::OpenWallet(_))
        ));
    }

    assert!(backup_transition(WalletSetupResponse::BackupConfirmed(true)).unwrap());
    assert!(!backup_transition(WalletSetupResponse::BackupConfirmed(false)).unwrap());

    let mnemonic = bip39::Mnemonic::parse(
        "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    )
    .expect("the test phrase is valid");
    assert!(matches!(
        seed_resolution_transition(SeedResolution::Generated(mnemonic.clone())),
        SetupFlow::BackupSeed(_)
    ));
    assert!(matches!(
        seed_resolution_transition(SeedResolution::Provided(mnemonic.clone())),
        SetupFlow::Finish(_, false)
    ));
    assert!(matches!(
        seed_resolution_transition(SeedResolution::Nothing),
        SetupFlow::ChooseSeed
    ));
    assert!(matches!(
        seed_resolution_transition(SeedResolution::Rejected(
            SeedChoiceError::InvalidSeedPhrase {
                message: "invalid".to_owned(),
            },
        )),
        SetupFlow::SeedDetails(
            WalletSetupRoute::Existing,
            Some(SeedChoiceError::InvalidSeedPhrase { .. })
        )
    ));
    assert!(matches!(
        seed_resolution_transition(SeedResolution::Rejected(SeedChoiceError::InvalidBackup {
            message: "invalid".to_owned(),
        },)),
        SetupFlow::SeedDetails(
            WalletSetupRoute::Backup,
            Some(SeedChoiceError::InvalidBackup { .. })
        )
    ));
    assert!(matches!(
        backup_flow_transition(mnemonic.clone(), true),
        SetupFlow::Finish(_, true)
    ));
    assert!(matches!(
        backup_flow_transition(mnemonic, false),
        SetupFlow::ChooseSeed
    ));
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn setup_start_uses_the_remembered_wallet_chooser_when_available() {
    assert!(matches!(
        initial_flow_transition(&[], None),
        SetupFlow::ChooseSeed
    ));

    let wallets = [RememberedWallet {
        id: "remembered".to_owned(),
        created_at_ms: 1.0,
    }];
    assert!(matches!(
        initial_flow_transition(&wallets, None),
        SetupFlow::SeedDetails(WalletSetupRoute::Open, None)
    ));
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn reopening_a_named_wallet_opens_it_or_asks_without_generating_a_seed() {
    let wallets = [
        RememberedWallet {
            id: "other".to_owned(),
            created_at_ms: 1.0,
        },
        RememberedWallet {
            id: "remembered".to_owned(),
            created_at_ms: 2.0,
        },
    ];
    assert!(matches!(
        initial_flow_transition(&wallets, Some("remembered")),
        SetupFlow::OpenWallet(WalletSetupChoice::StoredSeed { id }) if id == "remembered"
    ));
    assert!(matches!(
        initial_flow_transition(&wallets, Some("forgotten")),
        SetupFlow::ChooseSeed
    ));
    assert!(matches!(
        initial_flow_transition(&[], Some("forgotten")),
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
