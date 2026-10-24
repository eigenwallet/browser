import { expect, it, vi } from "vitest";
import {
  createCaptchaRegistry,
  CAPTCHA_SUBMISSION_ERROR,
  type WebsiteCaptchaRequest,
} from "./connectedCaptcha";
const challenge = {
  request_id: "challenge",
  site_key: "site",
  timeout_secs: 120,
  required: true,
};
function client(registry: ReturnType<typeof createCaptchaRegistry>) {
  const messages: {
    type: string;
    request?: WebsiteCaptchaRequest;
    nonce?: string;
  }[] = [];
  const connection = registry.createClient(
    (value) => messages.push(value as (typeof messages)[number]),
    vi.fn(),
  );
  connection.connect();
  return {
    connection,
    messages,
    request: () =>
      messages.filter((m) => m.type === "captcha").at(-1)!.request!,
  };
}
it("keeps both pages verifying until the engine confirms completion; first answer wins", async () => {
  const registry = createCaptchaRegistry();
  const answer = vi.fn(async () => {});
  registry.sync([challenge], answer);
  const a = client(registry),
    b = client(registry);
  a.connection.receive({
    nonce: a.request().nonce,
    kind: "token",
    token: "first",
  });
  b.connection.receive({
    nonce: b.request().nonce,
    kind: "token",
    token: "second",
  });
  await registry.submit(challenge.request_id, "extension-token");
  expect(answer).toHaveBeenCalledOnce();
  expect(answer).toHaveBeenCalledWith("challenge", "first");
  expect(a.request().submitted).toBe(true);
  expect(b.request().submitted).toBe(true);
  expect(a.messages.some((m) => m.type === "captcha-dismiss")).toBe(false);
  registry.sync([challenge], answer);
  expect(registry.snapshot().get("challenge")?.submitted).toBe(true);
  registry.sync([], answer);
  expect(a.messages.at(-1)).toEqual({
    type: "captcha-dismiss",
    nonce: a.request().nonce,
  });
  a.connection.receive({
    nonce: a.request().nonce,
    kind: "token",
    token: "stale",
  });
  expect(answer).toHaveBeenCalledOnce();
});
it("retains the challenge when a site disconnects and gives reconnects a fresh capability", async () => {
  const registry = createCaptchaRegistry(),
    answer = vi.fn(async () => {});
  registry.sync([challenge], answer);
  const first = client(registry),
    old = first.request().nonce;
  first.connection.disconnect();
  const replacement = client(registry);
  expect(replacement.request().nonce).not.toBe(old);
  replacement.connection.receive({ nonce: old, kind: "cancel" });
  first.connection.receive({ nonce: old, kind: "token", token: "stale" });
  expect(answer).not.toHaveBeenCalled();
  await registry.submit("challenge", "from-extension");
  expect(answer).toHaveBeenCalledOnce();
  expect(answer).toHaveBeenCalledWith("challenge", "from-extension");
  expect(replacement.request().submitted).toBe(true);
});
it("requires a current capability and a bounded non-empty token", () => {
  const registry = createCaptchaRegistry(),
    answer = vi.fn(async () => {});
  registry.sync([challenge], answer);
  const a = client(registry);
  for (const value of [
    null,
    {},
    { nonce: "wrong", kind: "token", token: "x" },
    { nonce: a.request().nonce, kind: "token", token: "" },
    { nonce: a.request().nonce, kind: "token", token: "x".repeat(16385) },
  ])
    a.connection.receive(value);
  expect(answer).not.toHaveBeenCalled();
});
it("shows command failures on both surfaces and preserves other pending challenges", async () => {
  const registry = createCaptchaRegistry(),
    answer = vi.fn(async () => {
      throw new Error("Answer rejected");
    });
  registry.sync([challenge, { ...challenge, request_id: "second" }], answer);
  const a = client(registry);
  await registry.submit("challenge", "token");
  expect(registry.snapshot().get("challenge")).toMatchObject({
    submitted: false,
    error: "Answer rejected",
  });
  expect(a.messages).toContainEqual(
    expect.objectContaining({
      request: expect.objectContaining({
        requestId: "challenge",
        error: CAPTCHA_SUBMISSION_ERROR,
      }),
    }),
  );
  registry.sync([{ ...challenge, request_id: "second" }], answer);
  expect(registry.snapshot().has("second")).toBe(true);
});

it("keeps private engine failures out of CAPTCHA website messages", async () => {
  const registry = createCaptchaRegistry();
  const privateError = "Engine failed at https://user:password@node.test/provider-token";
  registry.sync([challenge], async () => { throw new Error(privateError); });
  const site = client(registry);
  await registry.submit("challenge", "token");
  expect(registry.snapshot().get("challenge")?.error).toBe(privateError);
  expect(JSON.stringify(site.messages)).not.toContain("provider-token");
  expect(site.request().submitted).toBe(false);
});

it("shows a wallet tab the owner's challenges and sends its cancellation there", async () => {
  const replica = createCaptchaRegistry();
  const listener = vi.fn();
  replica.subscribe(listener);
  const cancel = vi.fn(async () => {});
  const status = {
    requestId: "challenge",
    siteKey: "site",
    submitted: false,
    error: null,
  };
  replica.received([status], cancel);
  replica.received([{ ...status }], cancel);
  expect(listener).toHaveBeenCalledOnce();
  expect(replica.snapshot().get("challenge")).toEqual(status);
  await replica.submit("challenge");
  expect(cancel).toHaveBeenCalledWith("challenge", undefined);
  replica.received([], cancel);
  expect(replica.snapshot().size).toBe(0);
});
