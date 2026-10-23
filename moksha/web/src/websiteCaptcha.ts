import type {
  WebsiteCaptchaRequest,
  WebsiteCaptchaResult,
} from "./connectedCaptcha";

type Delivery = WebsiteCaptchaRequest & {
  respond: (result: WebsiteCaptchaResult) => void;
};
let deliveries: ReadonlyMap<string, Delivery> = new Map();
const listeners = new Set<() => void>();
export const websiteCaptchaSnapshot = () => deliveries;
export function subscribeWebsiteCaptcha(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function publish(next: ReadonlyMap<string, Delivery>) {
  deliveries = next;
  for (const listener of listeners) listener();
}
export function receiveWebsiteCaptcha(
  request: unknown,
  respond: Delivery["respond"],
) {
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
  publish(
    new Map(deliveries).set(value.requestId!, {
      ...(value as WebsiteCaptchaRequest),
      respond,
    }),
  );
}
export function dismissWebsiteCaptcha(nonce: unknown) {
  publish(
    new Map([...deliveries].filter(([, request]) => request.nonce !== nonce)),
  );
}
export function clearWebsiteCaptchas() {
  publish(new Map());
}
export function answerWebsiteCaptcha(requestId: string, token?: string) {
  const request = deliveries.get(requestId);
  if (!request || request.submitted) return;
  request.respond({
    nonce: request.nonce,
    kind: token === undefined ? "cancel" : "token",
    ...(token === undefined ? {} : { token }),
  });
}
