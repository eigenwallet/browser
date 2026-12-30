import { configureStore } from "@reduxjs/toolkit";
import { expect, it, vi } from "vitest";
import {
  captchaSlice,
  delegatedChallengesChanged,
  selectDelegatedChallenges,
} from "@/state/captchaSlice";
import {
  createCaptchaRegistry,
  CAPTCHA_SUBMISSION_ERROR,
} from "./connectedCaptcha";
import type { WebsiteCaptchaRequest } from "@/protocol/captcha";

function createRegistry() {
  const store = configureStore({ reducer: { captcha: captchaSlice.reducer } });
  const statuses = () => selectDelegatedChallenges(store.getState());
  const registry = createCaptchaRegistry({
    get: statuses,
    set: (next) => store.dispatch(delegatedChallengesChanged(next)),
    subscribe: store.subscribe,
  });
  return { ...registry, statuses };
}
const challenge = {
  request_id: "challenge",
  site_key: "site",
  maker_address: "/dns4/maker.test/tcp/443/wss/p2p/12D3KooWMaker",
  timeout_secs: 120,
  required: true,
};
function client(registry: ReturnType<typeof createRegistry>) {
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
  const registry = createRegistry();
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
  expect(registry.statuses()["challenge"]?.submitted).toBe(true);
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
  const registry = createRegistry(),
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
  const registry = createRegistry(),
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
it("shows command failures on both surfaces without private details and preserves other pending challenges", async () => {
  const registry = createRegistry();
  const privateError =
    "Engine failed at https://user:password@node.test/provider-token";
  const answer = vi.fn(async () => {
    throw new Error(privateError);
  });
  registry.sync([challenge, { ...challenge, request_id: "second" }], answer);
  const site = client(registry);
  await registry.submit("challenge", "token");
  expect(registry.statuses()["challenge"]).toMatchObject({
    submitted: false,
    error: privateError,
  });
  expect(site.messages).toContainEqual(
    expect.objectContaining({
      request: expect.objectContaining({
        requestId: "challenge",
        error: CAPTCHA_SUBMISSION_ERROR,
      }),
    }),
  );
  expect(JSON.stringify(site.messages)).not.toContain("provider-token");
  expect(site.request().submitted).toBe(false);
  registry.sync([{ ...challenge, request_id: "second" }], answer);
  expect(registry.statuses()).toHaveProperty("second");
});
