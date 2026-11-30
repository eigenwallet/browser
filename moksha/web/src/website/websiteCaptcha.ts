import type {
  WebsiteCaptchaRequest,
  WebsiteCaptchaResult,
} from "@/protocol/captcha";

type Respond = (result: WebsiteCaptchaResult) => void;

const responders = new Map<string, { nonce: string; respond: Respond }>();

export function receiveWebsiteCaptcha(
  request: unknown,
  respond: Respond,
): WebsiteCaptchaRequest {
  if (typeof request !== "object" || request === null)
    throw new Error("Invalid CAPTCHA request from the extension");
  const value = request as Partial<WebsiteCaptchaRequest>;
  if (
    [value.requestId, value.nonce, value.siteKey].some(
      (part) =>
        typeof part !== "string" || part.length === 0 || part.length > 200,
    ) ||
    typeof value.submitted !== "boolean" ||
    !(value.error === null || typeof value.error === "string")
  )
    throw new Error("Invalid CAPTCHA request from the extension");
  const { requestId, nonce, siteKey, submitted, error } =
    value as WebsiteCaptchaRequest;
  if (submitted) responders.delete(requestId);
  else responders.set(requestId, { nonce, respond });
  return { requestId, nonce, siteKey, submitted, error };
}

export function dismissWebsiteCaptcha(nonce: string) {
  for (const [requestId, responder] of responders)
    if (responder.nonce === nonce) responders.delete(requestId);
}

export function clearWebsiteCaptchas() {
  responders.clear();
}

export function answerWebsiteCaptcha(requestId: string, token?: string) {
  const responder = responders.get(requestId);
  if (responder === undefined) return;
  responders.delete(requestId);
  responder.respond({
    nonce: responder.nonce,
    kind: token === undefined ? "cancel" : "token",
    ...(token === undefined ? {} : { token }),
  });
}
