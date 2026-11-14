import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  Reflect.deleteProperty(globalThis, "moksha-content-__MOKSHA_NETWORK__");
  vi.unstubAllGlobals();
  vi.resetModules();
});

type BridgeMessage = Record<string, unknown>;
async function bridgeFixture() {
  let receivePage!: (event: unknown) => void;
  let receiveExtension!: (message: unknown, sender: unknown) => unknown;
  type Port = {
    name: string;
    sender: { id: string; url: string; tab?: { id: number } };
    onMessage: { addListener: (fn: (message: BridgeMessage) => void) => void };
    onDisconnect: { addListener: (fn: () => void) => void };
    postMessage: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  };
  let connectPort!: (port: Port) => void;
  const window = {
    postMessage: vi.fn(),
    addEventListener: (_: string, fn: typeof receivePage) => {
      receivePage = fn;
    },
  };
  const runtime = {
    id: "moksha",
    getURL: (path: string) => `moz-extension://wallet/${path}`,
    sendMessage: vi
      .fn<(message: object) => Promise<unknown>>()
      .mockResolvedValue({ state: "connecting" }),
    onMessage: {
      addListener: (fn: typeof receiveExtension) => {
        receiveExtension = fn;
      },
    },
    onConnect: {
      addListener: (fn: typeof connectPort) => {
        connectPort = fn;
      },
    },
  };
  vi.stubGlobal("window", window);
  vi.stubGlobal("location", { origin: "https://site.test" });
  vi.stubGlobal("browser", { runtime });
  // @ts-expect-error Packaged directly by Firefox.
  await import("../firefox/content.ts");
  const page = (type: string, session = "current", extra = {}) =>
    receivePage({
      source: window,
      origin: "https://site.test",
      data: {
        channel: "moksha-page",
        network: "__MOKSHA_NETWORK__",
        buildCommit: "__MOKSHA_COMMIT__",
        type,
        session,
        ...extra,
      },
    });
  const attach = (
    sender: Port["sender"] = {
      id: "moksha",
      url: "moz-extension://wallet/background.html",
    },
  ) => {
    let receive!: (message: BridgeMessage) => void;
    let disconnect!: () => void;
    const port: Port = {
      name: "moksha-wallet",
      sender,
      onMessage: {
        addListener: (fn) => {
          receive = fn;
        },
      },
      onDisconnect: {
        addListener: (fn) => {
          disconnect = fn;
        },
      },
      postMessage: vi.fn(),
      disconnect: vi.fn(),
    };
    connectPort(port);
    receive?.({
      type: "attach",
      origin: "https://site.test",
      network: "__MOKSHA_NETWORK__",
      session: "current",
      buildCommit: "__MOKSHA_COMMIT__",
    });
    return { port, receive, disconnect };
  };
  return {
    runtime,
    window,
    page,
    attach,
    extension: (message: unknown, sender: unknown) =>
      receiveExtension(message, sender),
    grant: () =>
      receiveExtension(
        {
          type: "moksha-site-access-result",
          session: "current",
          allowed: true,
        },
        { id: "moksha", url: "moz-extension://wallet/background.html" },
      ),
  };
}

it("resumes only the current document's approval from the extension background", async () => {
  const f = await bridgeFixture();
  f.runtime.sendMessage.mockResolvedValue({ pending: true });
  f.page("connect", "current", { buildCommit: "wrong-build" });
  expect(f.runtime.sendMessage).not.toHaveBeenCalled();
  expect(f.window.postMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({ state: "update_required" }),
    "https://site.test",
  );
  f.page("connect");
  expect(f.runtime.sendMessage).toHaveBeenCalledOnce();
  await Promise.resolve();
  const decision = {
    type: "moksha-site-access-result",
    session: "current",
    allowed: true,
  };
  const background = {
    id: "moksha",
    url: "moz-extension://wallet/background.html",
  };
  f.extension(decision, { ...background, tab: { id: 5 } });
  f.extension(decision, { id: "moksha", url: "https://site.test" });
  f.extension({ ...decision, session: "previous" }, background);
  expect(f.runtime.sendMessage).toHaveBeenCalledOnce();
  await f.extension(decision, background);
  expect(f.runtime.sendMessage).toHaveBeenCalledTimes(2);
  await f.extension({ ...decision, allowed: false }, background);
  expect(f.runtime.sendMessage).toHaveBeenCalledTimes(2);
  expect(f.window.postMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({
      type: "status",
      state: "permission_required",
      session: "current",
    }),
    "https://site.test",
  );
});

it("queues an explicit connection when permission arrives during a passive probe", async () => {
  const f = await bridgeFixture();
  let resolve!: (value: unknown) => void;
  f.runtime.sendMessage.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  f.page("probe");
  await f.grant();
  expect(f.runtime.sendMessage).toHaveBeenCalledOnce();
  resolve({ state: "permission_required" });
  await vi.waitFor(() =>
    expect(f.runtime.sendMessage).toHaveBeenCalledTimes(2),
  );
  expect(f.runtime.sendMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({ probe: false, session: "current" }),
  );
});

it("reports a port state from its snapshots until it is lost, then rejects commands instead of dropping them", async () => {
  const f = await bridgeFixture();
  f.page("connect");
  await Promise.resolve();
  const channel = f.attach();
  f.page("probe");
  expect(f.window.postMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({ state: "connecting" }),
    "https://site.test",
  );
  expect(channel.port.disconnect).not.toHaveBeenCalled();
  channel.receive({
    type: "event",
    data: JSON.stringify({
      extensionSnapshot: { browserTaker: { lifecycle: { phase: "ready" } } },
    }),
  });
  f.page("probe");
  expect(f.window.postMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({ state: "connected" }),
    "https://site.test",
  );
  channel.receive({
    type: "event",
    data: JSON.stringify({
      extensionSnapshot: {
        browserTaker: {
          lifecycle: {
            phase: "dead",
            death: { reason: "stopped" },
            wasReady: true,
          },
        },
      },
    }),
  });
  f.page("probe");
  expect(f.window.postMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({ state: "engine_stopped" }),
    "https://site.test",
  );
  channel.disconnect();
  let resolve!: (value: unknown) => void;
  f.runtime.sendMessage.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  f.page("probe");
  f.page("probe");
  expect(f.window.postMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({ state: "wallet_closed" }),
    "https://site.test",
  );
  f.page("command", "current", {
    id: "estimate",
    command: { cmd: "sync_wallet" },
  });
  expect(f.window.postMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "rejected", id: "estimate" }),
    "https://site.test",
  );
  resolve({ state: "wallet_closed" });
  await Promise.resolve();
});

it("ignores an old connection result after a new channel session starts", async () => {
  const f = await bridgeFixture();
  let resolve!: (value: unknown) => void;
  f.runtime.sendMessage.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  f.page("connect");
  f.page("probe", "replacement");
  await Promise.resolve();
  const count = f.window.postMessage.mock.calls.length;
  resolve({ state: "permission_required" });
  await Promise.resolve();
  expect(f.window.postMessage).toHaveBeenCalledTimes(count);
  expect(f.runtime.sendMessage).toHaveBeenCalledTimes(2);
});

it("opens the extension only after a click, and reports a failed open without its error", async () => {
  const f = await bridgeFixture();
  vi.stubGlobal("navigator", { userActivation: { isActive: false } });
  f.page("probe");
  await Promise.resolve();
  f.runtime.sendMessage.mockClear();
  f.page("open");
  expect(f.runtime.sendMessage).not.toHaveBeenCalled();
  expect(f.window.postMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "open-failed" }),
    "https://site.test",
  );
  vi.stubGlobal("navigator", { userActivation: { isActive: true } });
  f.page("open");
  expect(f.runtime.sendMessage).toHaveBeenCalledWith({
    type: "moksha-open-wallet",
  });

  f.runtime.sendMessage.mockRejectedValueOnce(new Error("private detail"));
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  f.window.postMessage.mockClear();
  f.page("open");
  await vi.waitFor(() =>
    expect(f.window.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "open-failed" }),
      "https://site.test",
    ),
  );
  expect(f.window.postMessage.mock.lastCall?.[0]).not.toHaveProperty("error");
  error.mockRestore();
});

it.each([
  ["start_swap", true],
  ["resume_swap", true],
  ["cancel_swap", true],
  ["sync_wallet", false],
])(
  "sends %s only after a click (%s), and says so when there was none",
  async (cmd, needsClick) => {
    const f = await bridgeFixture();
    f.page("connect");
    await Promise.resolve();
    const channel = f.attach();
    channel.port.postMessage.mockClear();
    const send = (id: string) =>
      f.page("command", "current", { id, command: { cmd, args: {} } });

    vi.stubGlobal("navigator", { userActivation: { isActive: false } });
    send("scripted");
    if (needsClick) {
      expect(channel.port.postMessage).not.toHaveBeenCalled();
      expect(f.window.postMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({
          type: "rejected",
          id: "scripted",
          error: "This needs a click on the page. Your request was not sent.",
        }),
        "https://site.test",
      );
    } else {
      expect(channel.port.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "command", id: "scripted" }),
      );
    }

    vi.stubGlobal("navigator", { userActivation: { isActive: true } });
    send("clicked");
    expect(channel.port.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "command", id: "clicked" }),
    );
  },
);

it.each([
  [
    "a wallet tab",
    { id: "moksha", url: "moz-extension://wallet/index.html", tab: { id: 4 } },
  ],
  [
    "background.html opened in a tab",
    {
      id: "moksha",
      url: "moz-extension://wallet/background.html",
      tab: { id: 4 },
    },
  ],
  [
    "another extension page",
    { id: "moksha", url: "moz-extension://wallet/site-permission.html" },
  ],
])(
  "accepts the wallet connection only from the background page, not %s",
  async (_name, sender) => {
    const f = await bridgeFixture();
    f.page("connect");
    await Promise.resolve();
    const channel = f.attach(sender);
    expect(channel.port.postMessage).not.toHaveBeenCalled();
    f.page("command", "current", {
      id: "estimate",
      command: { cmd: "sync_wallet" },
    });
    expect(f.window.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "rejected", id: "estimate" }),
      "https://site.test",
    );
  },
);
