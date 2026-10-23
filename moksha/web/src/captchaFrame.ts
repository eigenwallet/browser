export const CAPTCHA_FRAME_MESSAGE = "moksha-captcha";
export type CaptchaFrameMessage =
  | { kind: "ready" | "open" | "close" }
  | { kind: "token" | "error"; value: string };

export function captchaFrameUrl(
  base: string | undefined,
  siteKey: string,
  nonce: string,
): URL {
  if (!base)
    throw new Error(
      "VITE_CAPTCHA_FRAME_URL is required for the Firefox extension",
    );
  const url = new URL(base);
  const local =
    url.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (!local && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.hash
  ) {
    throw new Error(
      "VITE_CAPTCHA_FRAME_URL must use HTTPS (or loopback HTTP), without credentials or a fragment",
    );
  }
  if (url.hostname === "invalid" || url.hostname.endsWith(".invalid")) {
    throw new Error(
      "VITE_CAPTCHA_FRAME_URL points to a placeholder; set the URL of a deployed CAPTCHA page",
    );
  }
  url.hash = new URLSearchParams({ siteKey, nonce }).toString();
  return url;
}

export function readCaptchaFrameMessage(
  data: unknown,
  nonce: string,
): CaptchaFrameMessage | null {
  if (
    typeof data !== "object" ||
    data === null ||
    !("type" in data) ||
    data.type !== CAPTCHA_FRAME_MESSAGE ||
    !("nonce" in data) ||
    data.nonce !== nonce ||
    !("kind" in data)
  )
    return null;
  if (data.kind === "ready" || data.kind === "open" || data.kind === "close")
    return { kind: data.kind };
  if (
    (data.kind === "token" || data.kind === "error") &&
    "value" in data &&
    typeof data.value === "string" &&
    data.value.length > 0 &&
    data.value.length <= 16_384
  )
    return { kind: data.kind, value: data.value };
  return null;
}

export function readCaptchaFrameEvent(
  event: MessageEvent,
  source: Window | null | undefined,
  origin: string,
  nonce: string,
): CaptchaFrameMessage | null {
  if (!source || event.source !== source || event.origin !== origin)
    return null;
  return readCaptchaFrameMessage(event.data, nonce);
}
