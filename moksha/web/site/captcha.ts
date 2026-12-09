import {
  loadHcaptcha,
  renderHcaptcha,
} from "../src/features/captcha/hcaptchaApi";
import {
  captchaRequest,
  type CaptchaFrameAnswer,
} from "../src/captchaFrameProtocol";

let started = false;

window.addEventListener("message", (event: MessageEvent) => {
  if (
    event.source !== window.parent ||
    window.parent === window ||
    !event.origin.startsWith("moz-extension://")
  )
    return;
  const request = captchaRequest(event.data);
  if (request === null || started) return;
  started = true;
  document.documentElement.style.colorScheme = request.theme;
  const answer = (message: CaptchaFrameAnswer) =>
    window.parent.postMessage(
      { nonce: request.nonce, ...message },
      event.origin,
    );

  loadHcaptcha()
    .then((api) => {
      const container = document.getElementById("captcha");
      if (container === null)
        throw new Error("The CAPTCHA page has no captcha element.");
      renderHcaptcha(
        api,
        container,
        request.siteKey,
        request.theme,
        request.size,
        (token) => answer({ type: "token", token }),
        () => answer({ type: "expired" }),
        (error) => answer({ type: "error", error: String(error) }),
        {
          open: () => answer({ type: "challenge", open: true }),
          close: () => answer({ type: "challenge", open: false }),
        },
      );
      answer({ type: "rendered" });
    })
    .catch((failure: unknown) =>
      answer({
        type: "error",
        error: failure instanceof Error ? failure.message : String(failure),
      }),
    );
});

window.parent.postMessage({ type: "ready" }, "*");
