import { WALLET_UI_PORT } from "../src/extension/platform/walletTab";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ANSWER, OFFSCREEN_CHECK, OFFSCREEN_FAILED, OFFSCREEN_PAGE, PLATFORM_CALL } from "./protocol";

type Listener = (message: unknown, sender: unknown, respond: (answer: unknown) => void) => unknown;

function installChrome() {
  const listeners: Listener[] = [];
  const api = {
    runtime: {
      id: "test-extension",
      getURL: (path: string) =>
        `chrome-extension://${path === "widget.html" ? "secret" : "test-extension"}/${path}`,
      getManifest: () => ({ permissions: ["storage"], host_permissions: ["https://a/*"] }),
      connect: vi.fn(),
      sendMessage: vi.fn(),
      onMessage: {
        addListener: (l: Listener) => listeners.push(l),
        removeListener: (l: Listener) => {
          const at = listeners.indexOf(l);
          if (at >= 0) listeners.splice(at, 1);
        },
      },
      onConnect: { addListener: () => undefined },
    },
  };
  Object.defineProperty(globalThis, "chrome", { value: api, configurable: true, writable: true });
  return { api, listeners };
}

afterEach(() => {
  vi.resetModules();
  Reflect.deleteProperty(globalThis as object, "chrome");
});

async function installWorker(
  getContexts: () => Promise<{ documentId: string }[]>,
  set: (values: unknown) => Promise<void>,
  extra: { runtime?: object; alarms?: object; session?: object } = {},
) {
  const { api, listeners } = installChrome();
  const event = { addListener: vi.fn() };
  const closeDocument = vi.fn();
  const createDocument = vi.fn();
  const localSet = vi.fn();
  const createTab = vi.fn();
  const setBadgeText = vi.fn();
  const onClicked = { addListener: vi.fn<(listener: () => void) => void>() };
  Object.assign(api.runtime, {
    onStartup: event,
    onInstalled: event,
    onUpdateAvailable: event,
    getContexts,
    ...extra.runtime,
  });
  Object.assign(api, {
    tabs: { onUpdated: event, onRemoved: event, create: createTab },
    windows: { onRemoved: event },
    permissions: { onRemoved: event },
    action: { onClicked, setBadgeText, setBadgeBackgroundColor: vi.fn() },
    alarms: { onAlarm: event, create: vi.fn(), get: async () => undefined, ...extra.alarms },
    offscreen: { closeDocument, createDocument },
    storage: {
      local: { set: localSet, setAccessLevel: async () => undefined },
      session: { get: async () => ({}), set, ...extra.session },
    },
  });
  await import("./serviceWorker");
  const sender = { id: api.runtime.id, url: api.runtime.getURL(OFFSCREEN_PAGE) };
  const send = (message: unknown, from = sender) =>
    new Promise((resolve) => listeners[0](message, from, resolve));
  return { receive: listeners[0], send, sender, localSet, closeDocument, createDocument, createTab, setBadgeText, click: onClicked.addListener.mock.calls[0][0] };
}

it("wakes a missing wallet without answering website registrations", async () => {
  const contexts = [{ documentId: "wallet" }];
  const lookup = vi.fn(async () => contexts.slice());
  const { receive, sender, createDocument, closeDocument } = await installWorker(lookup, vi.fn());
  const page = { ...sender, url: "https://site.test/", tab: { id: 1 }, frameId: 0 };
  const request = { type: "moksha-widget-register" };
  const respond = vi.fn();
  lookup.mockClear();
  for (const invalid of [
    { ...page, id: "another-extension" },
    { ...page, tab: undefined },
    { ...page, frameId: 1 },
    { ...page, url: sender.url },
  ])
    expect(receive(request, invalid, respond)).toBeUndefined();
  expect(lookup).not.toHaveBeenCalled();

  contexts.length = 0;
  for (let i = 0; i < 100; i++)
    expect(receive(request, page, respond)).toBeUndefined();
  await vi.waitFor(() => expect(createDocument).toHaveBeenCalledOnce());
  expect(lookup).toHaveBeenCalledOnce();
  expect(closeDocument).not.toHaveBeenCalled();
  expect(respond).not.toHaveBeenCalled();
});

it("accepts a missing registration reply report only from a top-level site", async () => {
  const contexts = [{ documentId: "wallet" }];
  const { receive, sender, createDocument } = await installWorker(async () => contexts.slice(), vi.fn());
  const page = { ...sender, url: "https://site.test/", tab: { id: 1 }, frameId: 0 };
  const request = { type: "moksha-ensure-offscreen" };
  const respond = vi.fn();
  contexts.length = 0;
  receive(request, { ...page, frameId: 1 }, respond);
  receive(request, { ...page, id: "another-extension" }, respond);
  expect(respond).not.toHaveBeenCalled();
  receive(request, page, respond);
  expect(respond).toHaveBeenCalledWith(null);
  await vi.waitFor(() => expect(createDocument).toHaveBeenCalledOnce());
});

it.each(["closed", "absent", "refused", "success", "unrelated"])(
  "checks for the wallet only on missing registration replies (%s)",
  async (kind) => {
    const { api } = installChrome();
    const { adaptedRuntime } = await import("./runtimeAdapter");
    const request = { type: kind === "unrelated" ? "other" : "moksha-widget-register" };
    const lost = new Error("channel closed");
    const send = vi.fn(async (message: unknown) => {
      if (message !== request) return null;
      if (kind === "closed" || kind === "unrelated") throw lost;
      if (kind === "refused") return { [ANSWER]: "error", error: "not allowed" };
      if (kind === "success") return { [ANSWER]: "value", value: { session: "s" } };
      return undefined;
    });
    api.runtime.sendMessage = send as never;
    const result = adaptedRuntime().sendMessage(request);
    if (kind === "refused") await expect(result).rejects.toThrow("not allowed");
    else if (kind === "success") await expect(result).resolves.toEqual({ session: "s" });
    else if (kind === "absent") await expect(result).resolves.toBeUndefined();
    else await expect(result).rejects.toBe(lost);
    const calls = [[request]];
    if (kind === "closed" || kind === "absent") calls.push([{ type: "moksha-ensure-offscreen" }]);
    expect(send.mock.calls).toEqual(calls);
  },
);

it("checks for a missing wallet when a framed widget loses its port", async () => {
  const contexts = [{ documentId: "wallet" }];
  const { receive, sender, createDocument, closeDocument } = await installWorker(
    async () => contexts.slice(),
    vi.fn(),
  );
  const frame = {
    ...sender,
    url: "chrome-extension://test-extension/widget.html#test-nonce",
    tab: { id: 1 },
    frameId: 2,
  };
  const request = { type: "moksha-ensure-offscreen" };
  const respond = vi.fn();
  receive(request, { ...frame, frameId: 0 }, respond);
  receive(request, { ...frame, url: "https://site.test/" }, respond);
  expect(respond).not.toHaveBeenCalled();
  contexts.length = 0;
  receive(request, frame, respond);
  expect(respond).toHaveBeenCalledWith(null);
  await vi.waitFor(() => expect(createDocument).toHaveBeenCalledOnce());
  expect(closeDocument).not.toHaveBeenCalled();
});

it("installs an update once no tab is open and no swap runs", async () => {
  const onUpdateAvailable = { addListener: vi.fn<(l: () => void) => void>() };
  const onAlarm = {
    addListener: vi.fn<(l: (alarm: { name: string }) => void) => void>(),
  };
  const reload = vi.fn();
  let tabs = [{ documentId: "wallet-tab" }];
  let idle = false;
  const session: Record<string, unknown> = {};
  await installWorker(
    (async (filter: { contextTypes: string[] }) =>
      filter.contextTypes[0] === "TAB"
        ? tabs
        : [{ documentId: "owner" }]) as never,
    async (values) => void Object.assign(session, values),
    {
      runtime: { onUpdateAvailable, reload, sendMessage: async () => idle },
      alarms: { onAlarm },
      session: { get: async () => session },
    },
  );
  const check = async () => {
    onAlarm.addListener.mock.calls[0][0]({ name: "moksha-offscreen-health" });
    await new Promise((resolve) => setTimeout(resolve, 5));
  };
  idle = true;
  tabs = [];
  await check();
  expect(reload).not.toHaveBeenCalled();
  tabs = [{ documentId: "wallet-tab" }];
  onUpdateAvailable.addListener.mock.calls[0][0]();
  await check();
  tabs = [];
  idle = false;
  await check();
  expect(reload).not.toHaveBeenCalled();
  idle = true;
  await check();
  expect(reload).toHaveBeenCalledOnce();
});

it.each([undefined, { name: "moksha-offscreen-health" }])("keeps a running alarm (%s)", async (alarm) => {
  const create = vi.fn();
  await installWorker(async () => [{ documentId: "owner" }], vi.fn(), {
    alarms: { create, get: async () => alarm },
  });
  await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(alarm ? 0 : 1));
});

it("asks for the wallet whenever a wallet tab connects", async () => {
  const { api } = installChrome();
  const sendMessage = vi.fn(async () => null);
  Object.assign(api.runtime, { sendMessage, connect: vi.fn() });
  const { adaptedRuntime } = await import("./runtimeAdapter");
  adaptedRuntime().connect({ name: "moksha-widget" });
  expect(sendMessage).not.toHaveBeenCalled();
  adaptedRuntime().connect({ name: WALLET_UI_PORT });
  expect(sendMessage).toHaveBeenCalledWith({ type: "moksha-ensure-offscreen" });
});

it("shows a failed start and opens the wallet's tab on a click", async () => {
  vi.useFakeTimers();
  const { receive, sender, setBadgeText, click, createTab } =
    await installWorker(async () => [{ documentId: "failed" }], vi.fn());
  receive({ type: OFFSCREEN_FAILED }, sender, vi.fn());
  await vi.advanceTimersByTimeAsync(0);
  expect(setBadgeText).toHaveBeenCalledWith({ text: "!" });
  click();
  await vi.advanceTimersByTimeAsync(15_000);
  vi.useRealTimers();
  expect(createTab).toHaveBeenCalledWith({
    url: "chrome-extension://test-extension/index.html",
  });
});

it.each([true, false])("a delayed write crosses an offscreen check (confirmed %s)", async (confirmed) => {
  const contexts = [{ documentId: "owner" }];
  const getContexts = vi.fn(async () => contexts);
  const { send, sender, localSet } = await installWorker(getContexts, vi.fn());
  let release!: () => void;
  getContexts.mockImplementationOnce(() => new Promise((resolve) => {
    release = () => resolve(contexts);
  }));
  const write = (theme: string) => send({
    type: PLATFORM_CALL,
    call: "storage.local.set",
    args: [{ theme }],
  });
  const old = write("old");
  const check = await send({ type: OFFSCREEN_CHECK }, confirmed ? sender : { ...sender, url: "about:blank" });
  expect(check).toEqual({ offscreen: confirmed });
  if (confirmed) await write("new");
  release();
  if (confirmed) {
    expect(await old).toEqual({ error: expect.stringContaining("replaced") });
  } else {
    expect(await old).toEqual({ value: undefined });
  }
  expect(localSet.mock.calls).toEqual([[{ theme: confirmed ? "new" : "old" }]]);
});

describe("a message listener that does not own the message", () => {
  it("answers undefined, never false, so another listener can still answer", async () => {
    const { listeners } = installChrome();
    const { adaptedRuntime } = await import("./runtimeAdapter");
    adaptedRuntime().onMessage.addListener((() => undefined) as never);
    const respond = vi.fn();
    const verdict = listeners[0]({ type: "not-mine" }, {}, respond);
    expect(verdict).toBeUndefined();
    expect(respond).not.toHaveBeenCalled();
  });

  it("keeps the channel open and answers when the listener does own it", async () => {
    const { listeners } = installChrome();
    const { adaptedRuntime } = await import("./runtimeAdapter");
    adaptedRuntime().onMessage.addListener((() => Promise.resolve({ session: "s" })) as never);
    const respond = vi.fn();
    expect(listeners[0]({ type: "mine" }, {}, respond)).toBe(true);
    await vi.waitFor(() => expect(respond).toHaveBeenCalled());
    expect(respond.mock.calls[0][0]).toEqual({ [ANSWER]: "value", value: { session: "s" } });
  });

  it("carries a refusal across as an error, as Firefox's rejection does", async () => {
    const { listeners } = installChrome();
    const { adaptedRuntime } = await import("./runtimeAdapter");
    adaptedRuntime().onMessage.addListener((() => Promise.reject(new Error("not allowed"))) as never);
    const respond = vi.fn();
    expect(listeners[0]({ type: "mine" }, {}, respond)).toBe(true);
    await vi.waitFor(() => expect(respond).toHaveBeenCalled());
    expect(respond.mock.calls[0][0]).toEqual({ [ANSWER]: "error", error: "not allowed" });
  });
});

describe("the manifest the shared code reads", () => {
  it("merges the V3 host permissions back into one list", async () => {
    installChrome();
    const { mergedManifest } = await import("./runtimeAdapter");
    expect(
      mergedManifest({ permissions: ["storage"], host_permissions: ["https://a/*"] }).permissions,
    ).toEqual(["storage", "https://a/*"]);
  });
});

describe("a proxied call", () => {
  it("goes as one message and carries the worker's error back", async () => {
    const { api } = installChrome();
    const sendMessage = vi.fn(async (message: unknown) => {
      const call = (message as { call?: string }).call;
      return call === "tabs.create"
        ? { error: "Only the offscreen document may make platform calls" }
        : { value: { k: 1 } };
    });
    api.runtime.sendMessage = sendMessage as never;
    vi.stubGlobal("fetch", vi.fn(async () => ({ json: async () => ({ permissions: [] }) })));
    const { installPlatformBridge } = await import("./platformBridge");
    await installPlatformBridge();
    const browser = (globalThis as unknown as {
      browser: {
        storage: { local: { get(k: string): Promise<unknown> } };
        tabs: { create(o: unknown): Promise<unknown> };
        runtime: { getURL(path: string): string };
      };
    }).browser;
    expect(browser.runtime.getURL("widget.html")).toBe(
      "chrome-extension://test-extension/widget.html",
    );

    await expect(browser.storage.local.get("k")).resolves.toEqual({ k: 1 });
    await expect(browser.tabs.create({ url: "x" })).rejects.toThrow(
      "Only the offscreen document",
    );
    expect(api.runtime.connect).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("fails rather than hanging when no worker answers", async () => {
    const { api } = installChrome();
    api.runtime.sendMessage = vi.fn(async () => undefined) as never;
    vi.stubGlobal("fetch", vi.fn(async () => ({ json: async () => ({ permissions: [] }) })));
    const { installPlatformBridge } = await import("./platformBridge");
    await installPlatformBridge();
    const browser = (globalThis as unknown as {
      browser: { storage: { local: { set(v: unknown): Promise<void> } } };
    }).browser;
    await expect(browser.storage.local.set({ k: 1 })).rejects.toThrow("did not answer");
    vi.unstubAllGlobals();
  });
});

describe("a forwarded event", () => {
  const install = async () => {
    const { api, listeners } = installChrome();
    api.runtime.sendMessage = vi.fn(async () => ({ value: undefined })) as never;
    vi.stubGlobal("fetch", vi.fn(async () => ({ json: async () => ({ permissions: [] }) })));
    const { installPlatformBridge } = await import("./platformBridge");
    await installPlatformBridge();
    return { listeners };
  };
  const worker = {
    id: "test-extension",
    url: "chrome-extension://test-extension/service-worker.js",
  };
  const fire = (listeners: Listener[], sender: unknown) => {
    const clicked = vi.fn();
    const browser = (globalThis as unknown as {
      browser: { action: { onClicked: { addListener(l: () => void): void } } };
    }).browser;
    browser.action.onClicked.addListener(clicked);
    for (const listener of listeners)
      listener(
        { type: "moksha-platform-event", event: "action.onClicked", args: [] } as never,
        sender as never,
        () => undefined,
      );
    return clicked;
  };

  it("is acted on when the service worker sent it", async () => {
    const { listeners } = await install();
    expect(fire(listeners, worker)).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it("is ignored from anything else", async () => {
    const { listeners } = await install();
    for (const sender of [
      { id: "test-extension", url: "chrome-extension://test-extension/index.html", tab: { id: 3 } },
      { ...worker, tab: { id: 3 } },
      { ...worker, frameId: 2 },
      { id: "other-extension", url: worker.url },
      { id: "test-extension", url: "chrome-extension://test-extension/widget.html" },
    ])
      expect(fire(listeners, sender)).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
