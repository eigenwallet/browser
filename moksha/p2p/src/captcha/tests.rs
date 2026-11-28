use super::{resolve_captcha, PENDING_CAPTCHAS};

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
