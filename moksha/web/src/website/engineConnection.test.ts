// @vitest-environment jsdom
import { configureStore } from "@reduxjs/toolkit";
import { afterEach, expect, it, vi } from "vitest";
import { subscribeExtensionOpenFailure } from "@/engine-client/extensionTransport";
import { ExtensionTransport } from "./engineConnection";
import packageJson from "../../package.json";
import { captchaSlice, selectDeliveredChallenges } from "@/state/captchaSlice";
import { engineSlice, selectExtensionConnection } from "@/state/engineSlice";
const transports: ExtensionTransport[] = [];
afterEach(() => {
  transports.splice(0).forEach((t) => t.close());
  vi.useRealTimers();
  vi.restoreAllMocks();
});
function fixture() {
  vi.useFakeTimers();
  const post = vi.spyOn(window, "postMessage").mockImplementation(() => {});
  const store = configureStore({
    reducer: { captcha: captchaSlice.reducer, engine: engineSlice.reducer },
  });
  const transport = new ExtensionTransport(store.dispatch);
  transports.push(transport);
  const request = post.mock.calls[0][0];
  const received: Record<string, unknown>[] = [];
  transport.onMessage({
    message: (data) => received.push(JSON.parse(data)),
    failure: () => undefined,
  });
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
  const delivered = () => selectDeliveredChallenges(store.getState());
  const connection = () => selectExtensionConnection(store.getState());
  return { post, transport, received, receive, delivered, connection };
}
it("recovers from a closed wallet without reloading or replaying commands", () => {
  const f = fixture();
  f.receive({
    type: "event",
    data: JSON.stringify({
      extensionSnapshot: { engine: { lifecycle: { phase: "ready" } } },
    }),
  });
  f.transport.send({
    request_id: "only-once",
    command: { cmd: "sync_wallet" },
  });
  f.receive({ type: "disconnected", error: "Wallet closed" });
  expect(() =>
    f.transport.send({
      request_id: "not-sent",
      command: { cmd: "sync_wallet" },
    }),
  ).toThrow("not connected");
  f.receive({
    type: "event",
    data: JSON.stringify({
      extensionSnapshot: { engine: { lifecycle: { phase: "ready" } } },
    }),
  });
  expect(f.connection().state).toBe("connected");
  expect(f.post.mock.calls.filter(([m]) => m.type === "command")).toHaveLength(
    1,
  );
  expect(f.received.some((event) => "engineDied" in event)).toBe(false);
});
it("reports a failed open without changing the connection state", () => {
  const f = fixture();
  f.receive({ type: "status", state: "connected" });
  const before = f.connection();
  const failed = vi.fn();
  const unsubscribe = subscribeExtensionOpenFailure(failed);
  f.receive({ type: "open-failed" });
  expect(failed).toHaveBeenCalledOnce();
  expect(f.connection()).toBe(before);
  unsubscribe();
  f.receive({ type: "open-failed" });
  expect(failed).toHaveBeenCalledOnce();
});
it("ignores stale document sessions", () => {
  const f = fixture();
  f.receive({ type: "status", session: "old", state: "connected" });
  expect(f.connection().state).toBe("checking");
});
it.each([undefined, "0".repeat(40)])(
  "blocks commands when the extension build is %s",
  (buildCommit) => {
    const f = fixture();
    f.receive({ type: "available", buildCommit });
    expect(f.connection().state).toBe("update_required");
    f.receive({ type: "status", state: "connected", buildCommit });
    expect(() =>
      f.transport.send({
        request_id: "blocked",
        command: { cmd: "sync_wallet" },
      }),
    ).toThrow("not connected");
    expect(f.post.mock.calls.some(([m]) => m.type === "command")).toBe(false);
    f.receive({ type: "status", state: "connected" });
    expect(f.connection().state).toBe("connecting");
    f.receive({
      type: "event",
      data: JSON.stringify({
        extensionSnapshot: { engine: { lifecycle: { phase: "ready" } } },
      }),
    });
    expect(f.connection().state).toBe("connected");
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
  expect(f.connection()).toEqual({
    state: "update_required",
    update: { installed, expected: website },
  });
});
it("refreshes the authorized channel after a missed heartbeat so challenges can be redelivered", () => {
  const f = fixture();
  f.receive({
    type: "event",
    data: JSON.stringify({
      extensionSnapshot: { engine: { lifecycle: { phase: "ready" } } },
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
  expect(f.connection().state).toBe("unavailable");
  expect(f.delivered()).toEqual({});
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
  expect(f.connection().state).toBe("connecting");
  expect(f.post.mock.calls.at(-1)![0].session).not.toBe(
    undeliveredSnapshotSession,
  );
  f.receive({
    type: "event",
    data: JSON.stringify({
      extensionSnapshot: { engine: { lifecycle: { phase: "ready" } } },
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
  expect(f.connection().state).toBe("connected");
  expect(f.delivered()["still-open"]?.nonce).toBe("fresh-nonce");
  expect(
    f.post.mock.calls.some(([message]) => message.type === "disconnect"),
  ).toBe(true);
});

it("probes after a paused page resumes before declaring a healthy channel lost", () => {
  const f = fixture();
  f.receive({
    type: "event",
    data: JSON.stringify({
      extensionSnapshot: { engine: { lifecycle: { phase: "ready" } } },
    }),
  });
  const session = f.post.mock.calls.at(-1)![0].session;
  vi.setSystemTime(Date.now() + 30_000);
  vi.advanceTimersByTime(2_000);
  expect(f.connection().state).toBe("connected");
  expect(f.post.mock.calls.at(-1)![0].session).toBe(session);
  expect(f.post.mock.calls.some(([m]) => m.type === "disconnect")).toBe(false);
});
