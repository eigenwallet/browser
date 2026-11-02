import { websiteCaptchaSnapshot } from "./websiteCaptcha";
// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  ExtensionTransport,
  subscribeExtensionOpenFailure,
} from "./extensionTransport";
import packageJson from "../package.json";
import {
  extensionConnectionSnapshot,
  setExtensionConnection,
} from "./extensionConnection";
const transports: ExtensionTransport[] = [];
afterEach(() => {
  transports.splice(0).forEach((t) => t.terminate());
  vi.useRealTimers();
  vi.restoreAllMocks();
  setExtensionConnection({ state: "checking" });
});
function fixture() {
  vi.useFakeTimers();
  const post = vi.spyOn(window, "postMessage").mockImplementation(() => {});
  const transport = new ExtensionTransport();
  transports.push(transport);
  const request = post.mock.calls[0][0];
  const received: Record<string, unknown>[] = [];
  transport.onmessage = (event) => received.push(JSON.parse(event.data));
  const receive = (message: object) =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source: window,
        origin: location.origin,
        data: {
          ...request,
          session: post.mock.calls.at(-1)![0].session,
          channel: "moksha-extension",
          ...message,
        },
      }),
    );
  return { post, transport, received, receive };
}
it("reports a failed open without changing the connection state", () => {
  const f = fixture();
  f.receive({ type: "status", state: "connected" });
  const before = extensionConnectionSnapshot();
  const failed = vi.fn();
  const unsubscribe = subscribeExtensionOpenFailure(failed);
  f.receive({ type: "open-failed" });
  expect(failed).toHaveBeenCalledTimes(1);
  expect(extensionConnectionSnapshot()).toBe(before);
  unsubscribe();
  f.receive({ type: "open-failed" });
  expect(failed).toHaveBeenCalledTimes(1);
});
it("keeps detecting an absent extension instead of reporting an engine crash", () => {
  const f = fixture();
  vi.advanceTimersByTime(10_000);
  expect(extensionConnectionSnapshot().state).toBe("unavailable");
  expect(f.received.some((event) => "engineDied" in event)).toBe(false);
  expect(f.post.mock.calls.filter(([m]) => m.type === "probe").length).toBe(5);
});
it("distinguishes permission, a closed wallet, and recovery without reloading or replaying commands", () => {
  const f = fixture();
  for (const state of [
    "permission_required",
    "permission_pending",
    "wallet_closed",
    "connecting",
  ]) {
    f.receive({ type: "status", state });
    expect(extensionConnectionSnapshot().state).toBe(state);
  }
  f.receive({
    type: "event",
    data: JSON.stringify({
      extensionSnapshot: { browserTaker: { died: null } },
    }),
  });
  f.transport.postMessage({
    request_id: "only-once",
    command: { cmd: "sync_wallet" },
  });
  f.receive({ type: "disconnected", error: "Wallet closed" });
  expect(() =>
    f.transport.postMessage({
      request_id: "not-sent",
      command: { cmd: "sync_wallet" },
    }),
  ).toThrow("not connected");
  f.receive({
    type: "event",
    data: JSON.stringify({
      extensionSnapshot: { browserTaker: { died: null } },
    }),
  });
  expect(extensionConnectionSnapshot().state).toBe("connected");
  expect(f.post.mock.calls.filter(([m]) => m.type === "command")).toHaveLength(
    1,
  );
  expect(f.received.some((event) => "engineDied" in event)).toBe(false);
});
it("ignores stale document sessions", () => {
  const f = fixture();
  f.receive({ type: "status", session: "old", state: "connected" });
  expect(extensionConnectionSnapshot().state).toBe("checking");
});
it.each([undefined, "0".repeat(40)])(
  "blocks commands when the extension build is %s",
  (buildCommit) => {
    const f = fixture();
    f.receive({ type: "available", buildCommit });
    expect(extensionConnectionSnapshot().state).toBe("update_required");
    f.receive({ type: "status", state: "connected", buildCommit });
    expect(() =>
      f.transport.postMessage({
        request_id: "blocked",
        command: { cmd: "sync_wallet" },
      }),
    ).toThrow("not connected");
    expect(f.post.mock.calls.some(([m]) => m.type === "command")).toBe(false);
    f.receive({ type: "status", state: "connected" });
    expect(extensionConnectionSnapshot().state).toBe("connecting");
    f.receive({
      type: "event",
      data: JSON.stringify({
        extensionSnapshot: { browserTaker: { died: null } },
      }),
    });
    expect(extensionConnectionSnapshot().state).toBe("connected");
  },
);
it.each([
  [
    { buildVersion: "0.9.6", buildCommit: "853ecd2183d3aaaa" },
    "v0.9.6 (853ecd2183d3)",
  ],
  [{ buildCommit: "853ecd2183d3aaaa" }, "build 853ecd2183d3"],
  [{ buildCommit: undefined }, "an unknown build"],
])("names both builds when they differ (%o)", (build, installed) => {
  const f = fixture();
  f.receive({ type: "available", ...build });
  const website = `v${packageJson.version} (${import.meta.env.VITE_GIT_COMMIT.slice(0, 12)})`;
  expect(extensionConnectionSnapshot()).toEqual({
    state: "update_required",
    update: { installed, expected: website },
  });
});
it("refreshes the authorized channel after a missed heartbeat so challenges can be redelivered", () => {
  const f = fixture();
  f.receive({
    type: "event",
    data: JSON.stringify({
      extensionSnapshot: { browserTaker: { died: null } },
    }),
  });
  f.receive({
    type: "captcha",
    request: {
      requestId: "still-open",
      siteKey: "key",
      nonce: "answer-nonce",
      submitted: false,
      error: null,
    },
  });
  const oldSession = f.post.mock.calls[0][0].session;
  vi.advanceTimersByTime(6_000);
  expect(extensionConnectionSnapshot().state).toBe("unavailable");
  expect(websiteCaptchaSnapshot().size).toBe(0);
  expect(f.post.mock.calls.at(-1)![0].session).not.toBe(oldSession);
  const before = f.received.length;
  f.receive({
    session: oldSession,
    type: "done",
    id: "expired-request",
    command: "sync_wallet",
  });
  expect(f.received).toHaveLength(before);
  const undeliveredSnapshotSession = f.post.mock.calls.at(-1)![0].session;
  f.receive({ type: "status", state: "connected" });
  expect(extensionConnectionSnapshot().state).toBe("connecting");
  expect(f.post.mock.calls.at(-1)![0].session).not.toBe(
    undeliveredSnapshotSession,
  );
  f.receive({
    type: "event",
    data: JSON.stringify({
      extensionSnapshot: { browserTaker: { died: null } },
    }),
  });
  f.receive({
    type: "captcha",
    request: {
      requestId: "still-open",
      siteKey: "key",
      nonce: "fresh-nonce",
      submitted: false,
      error: null,
    },
  });
  expect(extensionConnectionSnapshot().state).toBe("connected");
  expect(websiteCaptchaSnapshot().get("still-open")?.nonce).toBe("fresh-nonce");
  expect(
    f.post.mock.calls.some(([message]) => message.type === "disconnect"),
  ).toBe(true);
});

it("probes after a paused page resumes before declaring a healthy channel lost", () => {
  const f = fixture();
  f.receive({
    type: "event",
    data: JSON.stringify({
      extensionSnapshot: { browserTaker: { died: null } },
    }),
  });
  const session = f.post.mock.calls.at(-1)![0].session;
  vi.setSystemTime(Date.now() + 30_000);
  vi.advanceTimersByTime(2_000);
  expect(extensionConnectionSnapshot().state).toBe("connected");
  expect(f.post.mock.calls.at(-1)![0].session).toBe(session);
  expect(f.post.mock.calls.some(([m]) => m.type === "disconnect")).toBe(false);
});
