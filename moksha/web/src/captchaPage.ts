import {
  loadHcaptcha,
  renderHcaptcha,
  hcaptchaAutoRetryDelayMs,
} from "./hcaptchaApi";
import {
  CAPTCHA_FRAME_MESSAGE,
  type CaptchaFrameMessage,
} from "./captchaFrame";

const params = new URLSearchParams(location.hash.slice(1));
const nonce = params.get("nonce");
const siteKey = params.get("siteKey");
const container = document.getElementById("captcha")!;
function send(message: CaptchaFrameMessage) {
  parent.postMessage({ type: CAPTCHA_FRAME_MESSAGE, nonce, ...message }, "*");
}
async function startCaptcha() {
  if (parent === window || !nonce || !siteKey)
    throw new Error("Open this CAPTCHA from Eigenwallet.");
  const api = await loadHcaptcha();
  let remove: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retries = 0;
  let active = true;
  const render = () => {
    if (!active) return;
    if (remove) {
      send({ kind: "close" });
      remove();
    }
    remove = renderHcaptcha(
      api,
      container,
      siteKey,
      params.get("theme") === "dark" ? "dark" : "light",
      "normal",
      (value) => {
        clearTimeout(timer);
        send({ kind: "token", value });
      },
      () =>
        send({
          kind: "error",
          value: "The challenge expired. Please retry it.",
        }),
      (errorCode) => {
        if (!active || timer !== undefined) return;
        const delay = hcaptchaAutoRetryDelayMs(errorCode, retries);
        if (delay === null) {
          send({
            kind: "error",
            value: `hCaptcha could not complete the challenge (${errorCode}). Please retry it.`,
          });
          return;
        }
        retries += 1;
        timer = setTimeout(() => {
          timer = undefined;
          render();
        }, delay);
      },
      {
        open: () => send({ kind: "open" }),
        close: () => send({ kind: "close" }),
      },
    );
    send({ kind: "ready" });
  };
  window.addEventListener(
    "pagehide",
    () => {
      active = false;
      clearTimeout(timer);
      remove?.();
    },
    { once: true },
  );
  render();
}
void startCaptcha().catch((error: unknown) => {
  const value = error instanceof Error ? error.message : String(error);
  container.textContent = value;
  send({ kind: "error", value });
});
