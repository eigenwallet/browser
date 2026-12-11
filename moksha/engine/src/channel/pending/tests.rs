use super::{
    await_setup_response, await_withdraw_confirmation, resolve_setup, resolve_withdraw, setup_seed,
};
use bip39::Mnemonic;
use core::time::Duration;
use moksha_protocol::{
    BitcoinWithdrawDetails, BitcoinWithdrawDiscardReason, BitcoinWithdrawStep, Emitter,
    EngineEvent, WalletSetupResponse, WalletSetupStep,
};
use std::cell::RefCell;
use std::pin::pin;
use std::rc::Rc;
use uuid::Uuid;

const WORDS: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon \
                     abandon abandon about";

#[derive(Clone, Default)]
struct RecordingEmitter(Rc<RefCell<Option<String>>>);

impl RecordingEmitter {
    fn request_id(&self) -> String {
        self.0
            .borrow()
            .clone()
            .expect("the flow emitted a question")
    }
}

impl Emitter for RecordingEmitter {
    fn emit(&self, event: EngineEvent) {
        if let EngineEvent::WalletSetup(request) = &event {
            if !request.answered {
                self.0.borrow_mut().replace(request.request_id.clone());
            }
        }
        if let EngineEvent::BitcoinWithdraw(request) = event {
            let BitcoinWithdrawStep::Confirm { request_id, .. } = request.step else {
                panic!("only the Confirm step is a pending question");
            };
            self.0.borrow_mut().replace(request_id);
        }
    }
}

fn withdrawal() -> BitcoinWithdrawDetails {
    BitcoinWithdrawDetails {
        txid: "aa".to_owned(),
        address: "tb1q".to_owned(),
        amount_sats: 5000,
        fee_sats: 300,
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

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_withdrawal_is_confirmed_only_by_a_yes_to_its_own_request() {
    let emitter = RecordingEmitter::default();
    let mut ask = pin!(await_withdraw_confirmation(
        &emitter,
        Uuid::new_v4(),
        withdrawal(),
        Duration::from_secs(60),
    ));
    assert!(futures::poll!(ask.as_mut()).is_pending());

    resolve_withdraw("another-request", true).expect_err("no request has this id");
    assert!(futures::poll!(ask.as_mut()).is_pending());

    resolve_withdraw(&emitter.request_id(), true).expect("the request waits");
    assert_eq!(ask.await.expect("the request was answered"), Ok(()));
    resolve_withdraw(&emitter.request_id(), true).expect_err("the request is over");
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_rejected_withdrawal_is_discarded() {
    let emitter = RecordingEmitter::default();
    let mut ask = pin!(await_withdraw_confirmation(
        &emitter,
        Uuid::new_v4(),
        withdrawal(),
        Duration::from_secs(60),
    ));
    assert!(futures::poll!(ask.as_mut()).is_pending());

    resolve_withdraw(&emitter.request_id(), false).expect("the request waits");

    assert_eq!(
        ask.await.expect("the request was answered"),
        Err(BitcoinWithdrawDiscardReason::Rejected)
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_withdrawal_that_nobody_answers_is_discarded_and_takes_no_late_answer() {
    let emitter = RecordingEmitter::default();

    let discard = await_withdraw_confirmation(
        &emitter,
        Uuid::new_v4(),
        withdrawal(),
        Duration::from_millis(20),
    )
    .await
    .expect("the request timed out");

    assert_eq!(discard, Err(BitcoinWithdrawDiscardReason::TimedOut));
    resolve_withdraw(&emitter.request_id(), true).expect_err("the request is over");
}
