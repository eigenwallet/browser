use super::{await_setup_response, resolve_setup, setup_seed};
use bip39::Mnemonic;
use moksha_protocol::{Emitter, EngineEvent, WalletSetupResponse, WalletSetupStep};
use std::cell::RefCell;
use std::pin::pin;
use std::rc::Rc;

const WORDS: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon \
                     abandon abandon about";

#[derive(Clone, Default)]
struct RecordingEmitter(Rc<RefCell<Option<String>>>);

impl RecordingEmitter {
    fn request_id(&self) -> String {
        self.0
            .borrow()
            .clone()
            .expect("the flow emitted a setup step")
    }
}

impl Emitter for RecordingEmitter {
    fn emit(&self, event: EngineEvent) {
        if let EngineEvent::WalletSetup(request) = event {
            if !request.answered {
                self.0.borrow_mut().replace(request.request_id);
            }
        }
    }
}

fn backup_step() -> WalletSetupStep {
    WalletSetupStep::BackupSeed {
        first_wallet_setup: true,
    }
}

fn mnemonic() -> Option<Mnemonic> {
    Some(Mnemonic::parse(WORDS).expect("the test words are a BIP39 mnemonic"))
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn the_seed_of_a_backup_step_is_readable_only_until_the_step_is_answered() {
    let emitter = RecordingEmitter::default();
    let mut ask = pin!(await_setup_response(&emitter, backup_step(), mnemonic()));
    assert!(futures::poll!(ask.as_mut()).is_pending());
    let request_id = emitter.request_id();

    assert_eq!(
        setup_seed(&request_id).expect("the step waits for its answer"),
        WORDS
    );

    resolve_setup(&request_id, WalletSetupResponse::BackupConfirmed(true))
        .expect("the step waits for its answer");
    let error = setup_seed(&request_id).expect_err("an answered step shows no seed");
    assert!(error
        .to_string()
        .contains("No wallet-setup step is pending"));

    let response = ask.await.expect("the page answered the step");
    assert!(matches!(
        response,
        WalletSetupResponse::BackupConfirmed(true)
    ));
    assert!(setup_seed(&request_id).is_err());
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_dropped_backup_step_takes_its_seed_with_it() {
    let emitter = RecordingEmitter::default();
    {
        let mut ask = pin!(await_setup_response(&emitter, backup_step(), mnemonic()));
        assert!(futures::poll!(ask.as_mut()).is_pending());
        setup_seed(&emitter.request_id()).expect("the step waits for its answer");
    }

    let error = setup_seed(&emitter.request_id()).expect_err("a dropped step shows no seed");
    assert!(error
        .to_string()
        .contains("No wallet-setup step is pending"));
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn only_a_pending_step_with_a_seed_answers_a_seed_query() {
    let unknown = setup_seed("no-such-request").expect_err("an unknown id names no seed");
    assert!(unknown
        .to_string()
        .contains("No wallet-setup step is pending"));

    let emitter = RecordingEmitter::default();
    let mut ask = pin!(await_setup_response(
        &emitter,
        WalletSetupStep::Introduction,
        None
    ));
    assert!(futures::poll!(ask.as_mut()).is_pending());

    let error = setup_seed(&emitter.request_id()).expect_err("the introduction shows no seed");
    assert!(error.to_string().contains("shows no seed"));
}
