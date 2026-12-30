// @vitest-environment jsdom
import type { CommandRequest } from "gui-shared/models";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { ExtensionMessage, ExtensionPort } from "@/shared/lib/extensionApi";

const NONCE = "0123456789abcdef0123456789abcdef";
const SITE = {
  maker: { address: "/dns4/maker.test/tcp/443/wss/p2p/peer" },
  captchaUrl: "https://site.test/captcha.html",
};

beforeAll(async () => {
  await import("@/widgetTransport");
  await import("@/state/store");
}, 20_000);

beforeEach(() => vi.resetModules());

async function open(browser?: string) {
  const transport = await import("@/widgetTransport");
  const { store } = await import("@/state/store");
  const { selectDeliveredChallenges } = await import("@/state/captchaSlice");
  const { answerWebsiteCaptcha } = await import("@/website/websiteCaptcha");
  const sent: unknown[] = [];
  const messageListeners: ((message: ExtensionMessage) => void)[] = [];
  const disconnectListeners: (() => void)[] = [];
  const port: ExtensionPort = {
    name: "moksha-widget",
    postMessage: (message) => sent.push(message),
    disconnect: vi.fn(),
    onMessage: { addListener: (fn) => messageListeners.push(fn) },
    onDisconnect: { addListener: (fn) => disconnectListeners.push(fn) },
  };
  const connect = vi.fn((_options: { name: string }) => port);
  const sendMessage = vi.fn().mockResolvedValue(null);
  if (browser) vi.stubEnv("VITE_EXTENSION_BROWSER", browser);
  const site = transport.connectWidget(NONCE, {
    runtime: { connect, sendMessage },
  } as unknown as Parameters<typeof transport.connectWidget>[1]);
  site.catch(() => {});
  return {
    ...transport,
    store,
    selectDeliveredChallenges,
    answerWebsiteCaptcha,
    connect,
    sendMessage,
    port,
    sent,
    site,
    host: (message: object) => {
      for (const listener of messageListeners)
        listener(message as ExtensionMessage);
    },
    disconnect: () => {
      for (const listener of disconnectListeners) listener();
    },
  };
}

async function connected() {
  const widget = await open();
  widget.host({ type: "ready", ...SITE });
  const { engine } = await widget.site;
  const received: unknown[] = [];
  engine.onMessage((data) => received.push(JSON.parse(data)));
  return { ...widget, transport: engine, received };
}

it.each(["chrome", "firefox"])(
  "checks for a lost wallet after disconnect on %s",
  async (browser) => {
    try {
      const widget = await open(browser);
      widget.host({ type: "ready", ...SITE });
      await widget.site;
      expect(widget.sendMessage).not.toHaveBeenCalled();
      widget.disconnect();
      if (browser === "chrome") {
        expect(widget.sendMessage).toHaveBeenCalledWith({
          type: "moksha-ensure-offscreen",
        });
      } else {
        expect(widget.sendMessage).not.toHaveBeenCalled();
      }
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

it("asks Chrome to restore a wallet lost during the handshake", async () => {
  const getContexts = vi.fn().mockResolvedValue([]);
  try {
    const widget = await open("chrome");
    vi.stubGlobal("chrome", { runtime: { getContexts } });
    widget.disconnect();
    await expect(widget.site).rejects.toThrow("refused");
    expect(getContexts).toHaveBeenCalledWith({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
    expect(widget.sendMessage.mock.calls).toEqual([[{ type: "moksha-ensure-offscreen" }]]);
    expect(widget.connect).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

it.each([true, false])(
  "checks the spanning wallet when a private widget disconnects (present=%s)",
  async (present) => {
    const hasDocument = vi.fn().mockResolvedValue(present);
    const getContexts = vi.fn().mockResolvedValue([]);
    try {
      const widget = await open("chrome");
      vi.stubGlobal("chrome", {
        offscreen: { hasDocument },
        runtime: { getContexts },
      });
      widget.disconnect();
      await expect(widget.site).rejects.toThrow("refused");
      expect(hasDocument).toHaveBeenCalledOnce();
      expect(getContexts).not.toHaveBeenCalled();
      expect(widget.sendMessage.mock.calls).toEqual(
        present ? [] : [[{ type: "moksha-ensure-offscreen" }]],
      );
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  },
);

it("does not request the wallet for a refused widget", async () => {
  const getContexts = vi.fn().mockResolvedValue([{ documentId: "wallet" }]);
  try {
    const widget = await open("chrome");
    vi.stubGlobal("chrome", { runtime: { getContexts } });
    widget.disconnect();
    await expect(widget.site).rejects.toThrow("refused");
    expect(getContexts).toHaveBeenCalledOnce();
    expect(widget.sendMessage).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

it("presents its nonce and connects with what the wallet knows of the site", async () => {
  const widget = await open();
  expect(widget.connect).toHaveBeenCalledWith({ name: "moksha-widget" });
  expect(widget.sent).toEqual([{ type: "hello", nonce: NONCE }]);
  expect(widget.widgetConnectionSnapshot().state).toBe("closed");
  expect(() => widget.widgetSite()).toThrow("before it connected");

  widget.host({ type: "ready", ...SITE });

  await expect(widget.site).resolves.toMatchObject({ site: SITE });
  expect(widget.widgetConnectionSnapshot()).toEqual({ state: "connected" });
  expect(widget.widgetSite()).toEqual(SITE);
});

it("has one connection per frame", async () => {
  const widget = await open();
  expect(() => widget.connectWidget(NONCE)).toThrow("already connected");
});

it("takes a port that closes without an answer as a refusal", async () => {
  const widget = await open();
  widget.disconnect();
  await expect(widget.site).rejects.toThrow("refused this widget");
  expect(widget.widgetConnectionSnapshot().state).toBe("closed");
});

it("refuses a wallet that does not start with the handshake", async () => {
  const widget = await open();
  widget.host({ type: "event", data: "{}" });
  await expect(widget.site).rejects.toThrow("did not start with the widget");
  expect(widget.port.disconnect).toHaveBeenCalled();
  expect(widget.widgetConnectionSnapshot().state).toBe("closed");
});

it("tells the wallet when the engine listens", async () => {
  const widget = await open();
  widget.host({ type: "ready", ...SITE });
  const { engine } = await widget.site;
  expect(widget.sent).toEqual([{ type: "hello", nonce: NONCE }]);

  const received: unknown[] = [];
  engine.onMessage((data) => received.push(JSON.parse(data)));
  expect(widget.sent.at(-1)).toEqual({ type: "listen" });
  expect(() => engine.onMessage(vi.fn())).toThrow("already reads the port");

  widget.host({ type: "event", data: JSON.stringify({ n: 2 }) });
  expect(received).toEqual([{ n: 2 }]);
});

it("closes with the reason when an event arrives before the engine listens", async () => {
  const widget = await open();
  widget.host({ type: "ready", ...SITE });
  await widget.site;

  widget.host({ type: "event", data: JSON.stringify({ n: 1 }) });

  expect(widget.port.disconnect).toHaveBeenCalledOnce();
  expect(widget.widgetConnectionSnapshot()).toEqual({
    state: "closed",
    detail: "The wallet sent an engine message before the widget listened",
  });
});

it("does not listen on a port that closed before the engine read it", async () => {
  const widget = await open();
  widget.host({ type: "ready", ...SITE });
  const { engine } = await widget.site;
  widget.disconnect();
  const message = vi.fn();
  engine.onMessage(message);
  expect(widget.sent).toEqual([{ type: "hello", nonce: NONCE }]);
  expect(message).not.toHaveBeenCalled();
  expect(widget.widgetConnectionSnapshot().state).toBe("closed");
});

it("turns the wallet's answers into the engine's own messages", async () => {
  const widget = await connected();
  widget.host({ type: "done", id: "a", command: "sync_wallet" });
  widget.host({ type: "rejected", id: "b", error: "No", kind: "other" });
  expect(widget.received).toEqual([
    {
      channelName: "CommandDone",
      event: { request_id: "a", command: "sync_wallet" },
    },
    { commandRejected: { request_id: "b", error: "No", kind: "other" } },
  ]);
});

it("sends a command with its request ID", async () => {
  const widget = await connected();
  widget.transport.send({
    request_id: "request",
    command: { cmd: "sync_wallet" },
  } as CommandRequest);
  expect(widget.sent.at(-1)).toEqual({
    type: "command",
    id: "request",
    command: { cmd: "sync_wallet" },
  });
});

it("takes a delivered CAPTCHA to the store and sends its answer back", async () => {
  const widget = await connected();
  const request = {
    requestId: "captcha",
    siteKey: "key",
    submitted: false,
    error: null,
    nonce: "captcha-nonce",
  };
  widget.host({ type: "captcha", request });
  const delivered = widget.selectDeliveredChallenges(widget.store.getState());
  expect(delivered["captcha"]).toMatchObject({
    requestId: "captcha",
    siteKey: "key",
  });
  widget.answerWebsiteCaptcha("captcha", "token");
  expect(widget.sent.at(-1)).toEqual({
    type: "captcha-result",
    result: { nonce: "captcha-nonce", kind: "token", token: "token" },
  });
});

it("asks for the wallet and reports its height", async () => {
  const widget = await connected();
  widget.openWallet();
  widget.reportWidgetHeight(512);
  expect(widget.sent.slice(-2)).toEqual([
    { type: "open-wallet" },
    { type: "resize", height: 512 },
  ]);
});

it("shows the verification state that the wallet sends, until the port closes", async () => {
  const widget = await connected();
  const listener = vi.fn();
  widget.subscribeWidgetVerifying(listener);
  expect(widget.widgetVerifyingSnapshot()).toBe(false);

  widget.host({ type: "verify", active: true });
  expect(widget.widgetVerifyingSnapshot()).toBe(true);
  widget.host({ type: "verify", active: false });
  expect(widget.widgetVerifyingSnapshot()).toBe(false);
  widget.host({ type: "verify", active: true });
  expect(listener).toHaveBeenCalledTimes(3);

  widget.disconnect();
  expect(widget.widgetVerifyingSnapshot()).toBe(false);
});

it("closes on a verification state that is not a boolean", async () => {
  const widget = await connected();
  widget.host({ type: "verify", active: "yes" });
  expect(widget.port.disconnect).toHaveBeenCalledOnce();
  expect(widget.widgetVerifyingSnapshot()).toBe(false);
  expect(widget.widgetConnectionSnapshot()).toEqual({
    state: "closed",
    detail: "The wallet sent a verification state without a value",
  });
});

it("closes with the reason on a second handshake, and tells the engine", async () => {
  const widget = await connected();
  widget.host({ type: "ready", ...SITE });
  const closed = {
    state: "closed",
    detail: "The wallet sent a second widget handshake",
  };
  expect(widget.port.disconnect).toHaveBeenCalledOnce();
  expect(widget.widgetConnectionSnapshot()).toEqual(closed);
  expect(widget.received).toEqual([{ widgetConnection: closed }]);
});

it("stays closed after the port closes, and tells the engine", async () => {
  const widget = await connected();
  const listener = vi.fn();
  const unsubscribe = widget.subscribeWidgetConnection(listener);

  widget.disconnect();

  const closed = { state: "closed", detail: widget.WIDGET_CLOSED };
  expect(listener).toHaveBeenCalledOnce();
  expect(widget.widgetConnectionSnapshot()).toEqual(closed);
  expect(widget.received).toEqual([{ widgetConnection: closed }]);

  const sent = widget.sent.length;
  expect(() => widget.openWallet()).toThrow(widget.WIDGET_CLOSED);
  expect(() =>
    widget.transport.send({
      request_id: "late",
      command: { cmd: "sync_wallet" },
    } as CommandRequest),
  ).toThrow(widget.WIDGET_CLOSED);
  expect(() => widget.reportWidgetHeight(1)).not.toThrow();
  expect(widget.sent).toHaveLength(sent);

  unsubscribe();
});

it("closes, and tells the engine, when the port takes no message", async () => {
  const widget = await connected();
  widget.port.postMessage = () => {
    throw new Error("Attempt to postMessage on disconnected port");
  };

  expect(() =>
    widget.transport.send({
      request_id: "request",
      command: { cmd: "sync_wallet" },
    } as CommandRequest),
  ).toThrow(widget.WIDGET_CLOSED);

  const closed = { state: "closed", detail: widget.WIDGET_CLOSED };
  expect(widget.widgetConnectionSnapshot()).toEqual(closed);
  expect(widget.received).toEqual([{ widgetConnection: closed }]);
});

it("closes the port with the reason of a failure, once", async () => {
  const widget = await connected();
  widget.transport.fail("The engine completed unknown request x");
  widget.transport.fail("A later failure");

  const closed = {
    state: "closed",
    detail: "The engine completed unknown request x",
  };
  expect(widget.port.disconnect).toHaveBeenCalledOnce();
  expect(widget.widgetConnectionSnapshot()).toEqual(closed);
  expect(widget.received).toEqual([{ widgetConnection: closed }]);
});

it("sends nothing before the widget connected", async () => {
  const { openWallet } = await import("@/widgetTransport");
  expect(() => openWallet()).toThrow("before it connected");
});

it("disconnects only when the browser caches the widget", async () => {
  const events = vi.spyOn(window, "addEventListener");
  try {
    const widget = await connected();
    const hide = events.mock.calls.find(([type]) => type === "pagehide")?.[1];
    if (typeof hide !== "function") throw new Error("Missing pagehide listener");

    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    hide.call(window, { isTrusted: true, persisted: false } as PageTransitionEvent);
    expect(widget.port.disconnect).not.toHaveBeenCalled();

    expect(widget.widgetConnectionSnapshot().state).toBe("connected");
    hide.call(window, { isTrusted: true, persisted: true } as PageTransitionEvent);
    expect(widget.port.disconnect).toHaveBeenCalledTimes(1);
    expect(widget.widgetConnectionSnapshot().state).toBe("closed");
    widget.host({ type: "verify", active: true });
    expect(widget.widgetVerifyingSnapshot()).toBe(false);
  } finally {
    events.mockRestore();
  }
});
