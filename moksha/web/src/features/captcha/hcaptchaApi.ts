const HCAPTCHA_SCRIPT_ID = "moksha-hcaptcha-api";
const HCAPTCHA_ONLOAD_CALLBACK = "mokshaHcaptchaLoaded";
const HCAPTCHA_SCRIPT_URL = `https://js.hcaptcha.com/1/api.js?onload=${HCAPTCHA_ONLOAD_CALLBACK}&render=explicit&hl=en`;
export const HCAPTCHA_LOAD_TIMEOUT_MS = 20_000;
export const HCAPTCHA_UNREACHABLE_ERROR =
  "hCaptcha did not load. Check that js.hcaptcha.com is reachable, then retry.";

export interface HcaptchaApi {
  render(
    container: HTMLElement,
    options: {
      sitekey: string;
      theme: "light" | "dark";
      size: "normal" | "compact";
      callback: (token: string) => void;
      "expired-callback": () => void;
      "error-callback": (error: string) => void;
      "open-callback"?: () => void;
      "close-callback"?: () => void;
      "chalexpired-callback"?: () => void;
    },
  ): string | number;
  reset(widgetId: string | number): void;
  remove(widgetId: string | number): void;
}

interface HcaptchaWindow extends Window {
  hcaptcha?: HcaptchaApi;
  mokshaHcaptchaLoaded?: () => void;
}

let hcaptchaLoad: Promise<HcaptchaApi> | null = null;

function loadedApi(): HcaptchaApi | undefined {
  return (window as HcaptchaWindow).hcaptcha;
}

export function loadHcaptcha(): Promise<HcaptchaApi> {
  const available = loadedApi();
  if (available != null) {
    return Promise.resolve(available);
  }
  if (hcaptchaLoad != null) {
    return hcaptchaLoad;
  }

  hcaptchaLoad = new Promise((resolve, reject) => {
    const hcaptchaWindow = window as HcaptchaWindow;
    const existing = document.querySelector<HTMLScriptElement>(
      `#${HCAPTCHA_SCRIPT_ID}`,
    );
    const script = existing ?? document.createElement("script");
    const deadline = setTimeout(
      () => failed(HCAPTCHA_UNREACHABLE_ERROR),
      HCAPTCHA_LOAD_TIMEOUT_MS,
    );
    const failed = (reason: string) => {
      clearTimeout(deadline);
      script.remove();
      delete hcaptchaWindow.mokshaHcaptchaLoaded;
      hcaptchaLoad = null;
      reject(new Error(reason));
    };
    const ready = () => {
      const api = loadedApi();
      if (api == null) {
        failed("The hCaptcha API loaded without becoming available");
        return;
      }
      clearTimeout(deadline);
      delete hcaptchaWindow.mokshaHcaptchaLoaded;
      resolve(api);
    };
    hcaptchaWindow.mokshaHcaptchaLoaded = ready;
    script.addEventListener(
      "error",
      () => failed("The hCaptcha API could not be loaded"),
      { once: true },
    );
    if (existing != null) {
      return;
    }
    script.id = HCAPTCHA_SCRIPT_ID;
    script.src = HCAPTCHA_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.crossOrigin = "anonymous";
    document.head.appendChild(script);
  });

  return hcaptchaLoad;
}

export function renderHcaptcha(
  api: HcaptchaApi,
  container: HTMLElement,
  siteKey: string,
  theme: "light" | "dark",
  size: "normal" | "compact",
  onToken: (token: string) => void,
  onExpired: () => void,
  onError: (error: string) => void,
  visibility?: { open: () => void; close: () => void },
): () => void {
  let widgetId: string | number | null = null;
  widgetId = api.render(container, {
    sitekey: siteKey,
    theme,
    size,
    callback: onToken,
    "expired-callback": () => {
      if (widgetId != null) {
        api.reset(widgetId);
      }
      onExpired();
    },
    "error-callback": onError,
    ...(visibility
      ? {
          "open-callback": visibility.open,
          "close-callback": visibility.close,
          "chalexpired-callback": visibility.close,
        }
      : {}),
  });
  return () => {
    if (widgetId != null) {
      api.remove(widgetId);
    }
  };
}

export function hcaptchaAutoRetryDelayMs(
  errorCode: string,
  retriesSoFar: number,
): number | null {
  if (errorCode !== "network-error" && errorCode !== "internal-error") {
    return null;
  }
  return HCAPTCHA_AUTO_RETRY_DELAYS_MS[retriesSoFar] ?? null;
}

const HCAPTCHA_AUTO_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000];
