export interface CaptchaFrameRequest {
  nonce: string;
  siteKey: string;
  theme: "light" | "dark";
  size: "normal" | "compact";
}

export type CaptchaFrameAnswer =
  | { type: "rendered" }
  | { type: "challenge"; open: boolean }
  | { type: "token"; token: string }
  | { type: "expired" }
  | { type: "error"; error: string };

const SITE_KEY_LIMIT = 128;

export function captchaRequest(data: unknown): CaptchaFrameRequest | null {
  if (data === null || typeof data !== "object") return null;
  const { nonce, siteKey, theme, size } = data as Record<string, unknown>;
  if (
    typeof nonce !== "string" ||
    nonce.length > 64 ||
    typeof siteKey !== "string" ||
    siteKey.length === 0 ||
    siteKey.length > SITE_KEY_LIMIT ||
    (theme !== "light" && theme !== "dark") ||
    (size !== "normal" && size !== "compact")
  )
    return null;
  return { nonce, siteKey, theme, size };
}
