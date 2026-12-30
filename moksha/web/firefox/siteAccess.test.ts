import { expect, it, vi } from "vitest";
import {
  createWidgetRegistry,
  installSiteAccess,
  REGISTRATION_LIFETIME_MS,
  siteOrigin,
} from "../firefox/site-access";
import { DISABLED_SITES_KEY, hostPattern } from "../firefox/site-policy";

const SITE = "https://demo.example.org";
const WIDGET_URL = "moz-extension://wallet/widget.html";
const MAKER = {
  label: "Test maker",
  address:
    "/dns4/asb.example.org/tcp/443/wss/p2p/12D3KooWGAWDhDe68B89EScNMAR8XNzVSt8uMMWn8pwse6T2U68K",
  quoteUrl: "https://asb.example.org/quote",
};

function storageArea(values: Record<string, unknown>) {
  return {
    get: async (key: string | string[] | null) =>
      key === null
        ? { ...values }
        : Object.fromEntries(
            (Array.isArray(key) ? key : [key])
              .filter((k) => k in values)
              .map((k) => [k, values[k]]),
          ),
    set: async (next: object) => {
      Object.assign(values, next);
    },
    remove: async (keys: string | string[]) => {
      for (const key of [keys].flat()) delete values[key];
    },
  };
}

type Listener = (message: Record<string, unknown>) => void;

function widgetPort(sender: Record<string, unknown>, name = "moksha-widget") {
  let receive: Listener | undefined;
  const closed: (() => void)[] = [];
  return {
    port: {
      name,
      sender,
      onMessage: { addListener: (fn: Listener) => (receive = fn) },
      onDisconnect: { addListener: (fn: () => void) => closed.push(fn) },
      postMessage: vi.fn(),
      disconnect: vi.fn(),
    },
    say: (message: Record<string, unknown>) => receive?.(message),
    drop: () => closed.forEach((fn) => fn()),
    listened: () => receive !== undefined,
  };
}

function fixture(
  standardOrigins: string[] = [SITE],
  development = false,
  hostLoaded: Promise<void> = Promise.resolve(),
  hosts: string[] = [],
  grantLoopback = false,
  seedSession: Record<string, unknown> = {},
) {
  const session: Record<string, unknown> = { ...seedSession };
  const local: Record<string, unknown> = {};
  const hostAccess = new Set(hosts);
  const scripts = new Map<string, Record<string, unknown>>();
  const required = standardOrigins.map(hostPattern);
  const hostsRemoved = new Set<() => void>();
  const tabsUpdated = new Set<(id: number, change: object) => void>();
  const tabsRemoved = new Set<(id: number) => void>();
  let receive!: (
    message: Record<string, unknown>,
    sender: Record<string, unknown>,
  ) => unknown;
  let accept!: (port: unknown) => void;
  const api = {
    runtime: {
      id: "moksha",
      getURL: (path: string) => `moz-extension://wallet/${path}`,
      getManifest: () => ({
        permissions: ["storage", "scripting", "tabs", ...required],
      }),
      onMessage: { addListener: (fn: typeof receive) => (receive = fn) },
      onConnect: { addListener: (fn: typeof accept) => (accept = fn) },
    },
    storage: { session: storageArea(session), local: storageArea(local) },
    tabs: {
      query: vi.fn(
        async (
          _query: object,
        ): Promise<
          {
            id: number;
            windowId: number;
            url?: string;
            title?: string;
            pendingUrl?: string;
            incognito?: boolean;
            discarded?: boolean;
            status?: "loading" | "complete";
          }[]
        > => [],
      ),
      update: vi.fn(async (_id: number, _options: object) => ({})),
      create: vi.fn(async ({ windowId = 30 }: { windowId?: number }) => ({
        id: 20,
        windowId,
      })),
      sendMessage: vi.fn(
        async (
          _id: number,
          _message: object,
          _options: object,
        ): Promise<unknown> => {
          throw new Error("Receiving end does not exist");
        },
      ),
      onUpdated: {
        addListener: (fn: (id: number, change: object) => void) =>
          tabsUpdated.add(fn),
      },
      onRemoved: {
        addListener: (fn: (id: number) => void) => tabsRemoved.add(fn),
      },
    },
    windows: {
      update: vi.fn(async (_id: number, _options: object) => ({})),
    },
    scripting: {
      executeScript: vi.fn(async (_options: object) => []),
      getRegisteredContentScripts: vi.fn(async () =>
        [...scripts].map(([id, script]) => ({ id, ...script })),
      ),
      registerContentScripts: vi.fn(
        async (list: { id: string; [field: string]: unknown }[]) => {
          for (const script of list) {
            if (scripts.has(script.id))
              throw new Error(`Duplicate script ID ${script.id}`);
            scripts.set(script.id, script);
          }
        },
      ),
      unregisterContentScripts: vi.fn(async ({ ids }: { ids: string[] }) => {
        for (const id of ids) scripts.delete(id);
      }),
    },
    permissions: {
      contains: vi.fn(async ({ origins }: { origins: string[] }) =>
        origins.every(
          (pattern) => hostAccess.has(pattern) || required.includes(pattern),
        ),
      ),
      remove: vi.fn(async ({ origins }: { origins: string[] }) => {
        for (const pattern of origins) hostAccess.delete(pattern);
        return true;
      }),
      getAll: vi.fn(async () => ({
        origins: [...required, ...hostAccess],
      })),
      onRemoved: {
        addListener: (fn: () => void) => hostsRemoved.add(fn),
      },
    },
  };
  const host = {
    serve: vi.fn((_port: unknown, _registration: object) => {}),
    closeSites: vi.fn((_filter?: object) => {}),
  };
  const reportFailure = vi.fn(
    async (_origin: string | null, _error: unknown) => {},
  );
  const restart = () => {
    hostsRemoved.clear();
    tabsUpdated.clear();
    tabsRemoved.clear();
    installSiteAccess(
      {
        standardOrigins,
        network: "testnet",
        development,
        grantLoopback,
        widgets: hostLoaded.then(() => host),
        reportFailure,
      },
      api as unknown as ExtensionBrowser,
    );
  };
  restart();
  const send = async (
    message: Record<string, unknown>,
    sender: Record<string, unknown>,
  ) => receive(message, sender);
  const register = (url: string = SITE, sender = {}, message = {}) =>
    send(
      {
        type: "moksha-widget-register",
        network: "testnet",
        maker: JSON.stringify(MAKER),
        ...message,
      },
      { id: "moksha", frameId: 0, url, tab: { id: 1 }, ...sender },
    ) as Promise<{ session: string; nonce: string }>;
  const connect = async (nonce: unknown, sender = {}) => {
    const frame = widgetPort({
      id: "moksha",
      url: `${WIDGET_URL}#${String(nonce)}`,
      frameId: 5,
      tab: { id: 1 },
      ...sender,
    });
    accept(frame.port);
    frame.say({ type: "hello", nonce });
    await vi.waitFor(() =>
      expect(
        host.serve.mock.calls.length + frame.port.disconnect.mock.calls.length,
      ).toBeGreaterThan(0),
    );
    return frame;
  };
  const setSite = (enabled: boolean, origin = SITE) =>
    send({ type: "moksha-set-site", origin, enabled }, walletSender);
  return {
    api,
    session,
    local,
    host,
    reportFailure,
    send,
    register,
    connect,
    setSite,
    accept,
    restart,
    scripts,
    hostAccess,
    grantHost: async (pattern: string) => {
      await vi.waitFor(() => expect(api.permissions.getAll).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve));
      hostAccess.add(pattern);
    },
    loadTab: (id: number, url?: string) => {
      for (const fn of tabsUpdated) fn(id, { status: "loading", url });
    },
    finishTab: (id: number) => {
      for (const fn of tabsUpdated) fn(id, { status: "complete" });
    },
    navigateTab: (id: number, url: string) => {
      for (const fn of tabsUpdated) fn(id, { url });
    },
    openSettings: () => {
      const settings = widgetPort(walletSender, "moksha-sites");
      accept(settings.port);
      return settings;
    },
    closeTab: (id: number) => {
      for (const fn of tabsRemoved) fn(id);
    },
    removeHost: (pattern: string) => {
      hostAccess.delete(pattern);
      for (const fn of hostsRemoved) fn();
    },
  };
}

type Fixture = ReturnType<typeof fixture>;

const OTHER = "https://swap.test";
const OTHER_GRANT = `moksha-site:${OTHER}`;

const walletSender = {
  id: "moksha",
  url: "moz-extension://wallet/index.html",
  frameId: 0,
  tab: { id: 3, windowId: 7 },
};

const site = {
  origin: SITE,
  privateWindow: false,
  tabId: 1,
  network: "testnet",
  maker: MAKER,
  captchaUrl: `${SITE}/captcha.html`,
};

function issue(registry: ReturnType<typeof createWidgetRegistry>) {
  const registered = registry.register(site);
  if (!("nonce" in registered)) throw new Error("The tab got no nonce");
  return registered.nonce;
}

it("gives a nonce to one frame of the registering tab, once", () => {
  const registry = createWidgetRegistry();
  const nonce = issue(registry);
  expect(nonce).toMatch(/^[0-9a-f]{32}$/);
  expect(() => registry.claim(nonce, 2)).toThrow("another tab");
  expect(registry.claim(nonce, 1)).toEqual({ ...site, nonce });
  expect(() => registry.claim(nonce, 1)).toThrow("unknown, used or expired");
});

it("drops a registration whose frame did not load in time", () => {
  let now = 1_000;
  const registry = createWidgetRegistry(() => now);
  const nonce = issue(registry);
  now += REGISTRATION_LIFETIME_MS;
  expect(() => registry.claim(nonce, 1)).toThrow("unknown, used or expired");
});

it.each([undefined, 7, "", "abc", "g".repeat(32), "A".repeat(32)])(
  "refuses the malformed nonce %j",
  (nonce) => {
    const registry = createWidgetRegistry();
    registry.register(site);
    expect(() => registry.claim(nonce, 1)).toThrow("presented no nonce");
  },
);

it("bounds the registrations that wait per tab, and says when the oldest expires", () => {
  let now = 0;
  const registry = createWidgetRegistry(() => now);
  issue(registry);
  now = 3_000;
  for (let tags = 1; tags < 64; tags++) issue(registry);
  now = 4_000;
  expect(registry.register(site)).toEqual({
    wait: REGISTRATION_LIFETIME_MS - 4_000,
  });
  expect(registry.register({ ...site, tabId: 2 })).toEqual({
    nonce: expect.stringMatching(/^[0-9a-f]{32}$/),
  });
  now = REGISTRATION_LIFETIME_MS;
  expect(issue(registry)).toMatch(/^[0-9a-f]{32}$/);
});

it("rejects subframes and senders outside the extension", () => {
  const sender = {
    id: "moksha",
    url: SITE,
    frameId: 0,
    tab: { id: 1, windowId: 1, incognito: false },
  };
  expect(siteOrigin(sender, "moksha")).toBe(SITE);
  expect(() => siteOrigin({ ...sender, frameId: 2 }, "moksha")).toThrow();
  expect(() => siteOrigin({ ...sender, id: "other" }, "moksha")).toThrow();
  expect(() =>
    siteOrigin(
      { ...sender, url: "moz-extension://wallet/index.html" },
      "moksha",
    ),
  ).toThrow("Unsupported website origin");
});

it("registers a widget for an allowed site with nothing to approve", async () => {
  const f = fixture();
  const { nonce } = await f.register(`${SITE}/swaps/btc?x=1#y`);
  const frame = await f.connect(nonce);
  expect(f.host.serve).toHaveBeenCalledOnce();
  expect(f.host.serve).toHaveBeenCalledWith(frame.port, {
    nonce,
    origin: SITE,
    privateWindow: false,
    tabId: 1,
    network: "testnet",
    maker: MAKER,
    captchaUrl: `${SITE}/swaps/captcha.html`,
  });
  expect(frame.port.disconnect).not.toHaveBeenCalled();
  expect(f.session).toEqual({ [`moksha-site-seen:${SITE}`]: SITE });
});

it.each([
  ["https://evil.example", "has not given the extension access"],
  ["http://localhost:8888", "Only an HTTPS website"],
  ["http://plain.example", "Only an HTTPS website"],
])(
  "grants nothing and asks nothing for %s, which the wallet never enabled",
  async (origin, refusal) => {
    const f = fixture([SITE, "https://atomic.orangefren.com"], false);
    const website = { id: "moksha", frameId: 0, url: origin, tab: { id: 1 } };
    await expect(f.register(origin, {}, { origin: SITE })).rejects.toThrow(
      "not enabled",
    );
    expect(
      await f.send({ type: "moksha-set-site", origin, enabled: true }, website),
    ).toBeUndefined();
    expect(
      await f.send({ type: "moksha-list-open-tabs" }, website),
    ).toBeUndefined();
    await expect(f.setSite(true, origin)).rejects.toThrow(refusal);
    const sites = (await f.send(
      { type: "moksha-list-sites" },
      walletSender,
    )) as { origin: string }[];
    expect(sites.some((entry) => entry.origin === origin)).toBe(false);
    expect(f.session).toEqual({});
    expect(f.local).toEqual({});
    expect(f.scripts.size).toBe(0);
  },
);

it("never grants a plain HTTP site, also with its host permission", async () => {
  const f = fixture([SITE], false, Promise.resolve(), [
    "http://plain.example/*",
  ]);
  await expect(f.setSite(true, "http://plain.example")).rejects.toThrow(
    "Only an HTTPS website",
  );
  f.session["moksha-site:http://plain.example"] = true;
  await expect(f.register("http://plain.example")).rejects.toThrow(
    "not enabled",
  );
});

it("gives an enabled site outside the list a widget like a listed site, in private and normal windows", async () => {
  const f = fixture();
  await f.grantHost(`${OTHER}/*`);
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: `${OTHER}/offer` },
    { id: 2, windowId: 8, url: `${OTHER}/offer`, incognito: true },
    { id: 3, windowId: 7, url: "https://other.test/" },
  ]);
  expect(await f.setSite(true, OTHER)).toEqual({ ok: true });
  expect(f.session).toEqual({ [OTHER_GRANT]: true });
  expect(f.local).toEqual({});
  expect([...f.scripts.values()]).toEqual([
    {
      id: `moksha-site:${OTHER}`,
      matches: [`${OTHER}/*`],
      js: ["content.js"],
      runAt: "document_start",
      allFrames: false,
      persistAcrossSessions: false,
    },
  ]);
  await vi.waitFor(() =>
    expect(f.api.scripting.executeScript).toHaveBeenCalledTimes(2),
  );
  expect(f.api.scripting.executeScript.mock.calls).toEqual([
    [{ target: { tabId: 1, frameIds: [0] }, files: ["content.js"] }],
    [{ target: { tabId: 2, frameIds: [0] }, files: ["content.js"] }],
  ]);

  const { nonce } = await f.register(`${OTHER}/swaps/btc?x=1`);
  const frame = await f.connect(nonce, {
    tab: { id: 1, url: `${OTHER}/swaps/btc` },
  });
  expect(f.host.serve).toHaveBeenCalledWith(frame.port, {
    nonce,
    origin: OTHER,
    privateWindow: false,
    tabId: 1,
    network: "testnet",
    maker: MAKER,
    captchaUrl: `${OTHER}/swaps/captcha.html`,
  });
  expect(await f.send({ type: "moksha-list-sites" }, walletSender)).toEqual([
    { origin: SITE, enabled: true, standard: true, unreachedTabs: 0 },
    { origin: OTHER, enabled: true, standard: false, unreachedTabs: 0 },
  ]);
  const privateTab = { tab: { id: 2, incognito: true } };
  const second = await f.connect(
    (await f.register(OTHER, privateTab)).nonce,
    privateTab,
  );
  await vi.waitFor(() => expect(f.host.serve).toHaveBeenCalledTimes(2));
  expect(f.host.serve).toHaveBeenLastCalledWith(
    second.port,
    expect.objectContaining({ origin: OTHER, tabId: 2, privateWindow: true }),
  );
  await expect(f.register(`${OTHER}:8443`)).rejects.toThrow("not enabled");
});

it("closes the widgets of a site that the Settings turn off, and gives its host back", async () => {
  const f = fixture();
  await f.grantHost(`${OTHER}/*`);
  await f.setSite(true, OTHER);
  const { nonce } = await f.register(OTHER);
  await f.setSite(false, OTHER);
  expect(f.host.closeSites).toHaveBeenCalledOnce();
  expect(f.host.closeSites).toHaveBeenCalledWith({ origin: OTHER });
  expect(f.scripts.size).toBe(0);
  expect(f.api.permissions.remove).toHaveBeenCalledWith({
    origins: [`${OTHER}/*`],
  });
  expect(f.local).toEqual({});
  await expect(f.register(OTHER)).rejects.toThrow("not enabled");
  const frame = await f.connect(nonce);
  expect(frame.port.disconnect).toHaveBeenCalledOnce();
  expect(f.host.serve).not.toHaveBeenCalled();
  expect(
    await f.send({ type: "moksha-list-sites" }, walletSender),
  ).toContainEqual({
    origin: OTHER,
    enabled: false,
    standard: false,
    unreachedTabs: 0,
  });
  await expect(f.setSite(true, OTHER)).rejects.toThrow(
    "has not given the extension access",
  );
});

it.each([
  ["a site outside the list", OTHER, "session"] as const,
  ["a listed site", SITE, "local"] as const,
])(
  "serves no frame of %s after its widgets were closed",
  async (_name, origin, area) => {
    const f = fixture();
    await f.grantHost(`${OTHER}/*`);
    await f.setSite(true, OTHER);
    const { nonce } = await f.register(origin);
    const order: string[] = [];
    f.host.serve.mockImplementation(() => order.push("serve"));
    f.host.closeSites.mockImplementation(() => order.push("close"));
    const storage = f.api.storage[area];
    const get = storage.get;
    let release!: () => void;
    const read = vi
      .spyOn(storage, "get")
      .mockImplementationOnce(async (key) => {
        const value = await get(key);
        await new Promise<void>((resolve) => (release = resolve));
        return value;
      });
    const frame = f.connect(nonce, { tab: { id: 1, url: `${origin}/` } });
    await vi.waitFor(() => expect(release).toBeDefined());
    const off = f.setSite(false, origin);
    await new Promise((resolve) => setTimeout(resolve));
    release();
    await Promise.all([frame, off]);
    read.mockRestore();
    expect(order).toEqual(["serve", "close"]);
    await expect(f.register(origin)).rejects.toThrow();
  },
);

it("makes the content script of an open page try again, and injects it only where none answers", async () => {
  const f = fixture();
  await f.grantHost(`${OTHER}/*`);
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: `${OTHER}/offer` },
    { id: 2, windowId: 7, url: `${OTHER}/other` },
  ]);
  f.api.tabs.sendMessage.mockImplementation(async (id) => {
    if (id !== 1) throw new Error("Receiving end does not exist");
    return true;
  });
  await f.setSite(true, OTHER);
  await vi.waitFor(() =>
    expect(f.api.scripting.executeScript).toHaveBeenCalledOnce(),
  );
  expect(f.api.tabs.sendMessage.mock.calls).toEqual([
    [
      1,
      {
        type: "moksha-widget-retry",
        session: expect.stringMatching(/^[0-9a-f]{32}$/),
      },
      { frameId: 0 },
    ],
    [
      2,
      {
        type: "moksha-widget-retry",
        session: expect.stringMatching(/^[0-9a-f]{32}$/),
      },
      { frameId: 0 },
    ],
  ]);
  expect(f.api.scripting.executeScript).toHaveBeenCalledOnce();
  expect(f.api.scripting.executeScript).toHaveBeenCalledWith({
    target: { tabId: 2, frameIds: [0] },
    files: ["content.js"],
  });

  f.api.tabs.query.mockResolvedValue([{ id: 3, windowId: 7, url: `${SITE}/` }]);
  await f.setSite(false);
  f.api.tabs.sendMessage.mockClear();
  await f.setSite(true);
  await vi.waitFor(() => expect(f.api.tabs.sendMessage).toHaveBeenCalledOnce());
  expect(f.api.tabs.sendMessage.mock.calls).toEqual([
    [
      3,
      {
        type: "moksha-widget-retry",
        session: expect.stringMatching(/^[0-9a-f]{32}$/),
      },
      { frameId: 0 },
    ],
  ]);
});

it("gives the host permission back when the grant cannot be stored, and reports that failure", async () => {
  const f = fixture();
  await f.grantHost(`${OTHER}/*`);
  vi.spyOn(f.api.storage.session, "set").mockRejectedValueOnce(
    new Error("Session storage is full"),
  );
  await expect(f.setSite(true, OTHER)).rejects.toThrow(
    "Session storage is full",
  );
  expect(f.api.permissions.remove).toHaveBeenCalledWith({
    origins: [`${OTHER}/*`],
  });
  expect(f.hostAccess.size).toBe(0);
  expect(f.session).toEqual({});
  expect(f.scripts.size).toBe(0);
  await expect(f.register(OTHER)).rejects.toThrow("not enabled");
});

async function tabsToReload(f: Fixture, origin = OTHER) {
  const sites = (await f.send({ type: "moksha-list-sites" }, walletSender)) as {
    origin: string;
    unreachedTabs: number;
  }[];
  return sites.find((site) => site.origin === origin)?.unreachedTabs;
}

it("reports a page that the widget did not reach, tells the Settings to reload it, and keeps the grant", async () => {
  const f = fixture();
  await f.grantHost(`${OTHER}/*`);
  const settings = f.openSettings();
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: `${OTHER}/offer` },
    { id: 2, windowId: 7, url: `${OTHER}/other` },
  ]);
  f.api.scripting.executeScript.mockRejectedValueOnce(
    new Error("Missing host permission for the tab"),
  );
  expect(await f.setSite(true, OTHER)).toEqual({ ok: true });
  await vi.waitFor(() =>
    expect(f.reportFailure).toHaveBeenCalledWith(
      OTHER,
      new Error(
        "The swap widget did not reach the open page in tab 1. Error: Missing host permission for the tab",
      ),
    ),
  );
  expect(await tabsToReload(f)).toBe(1);
  expect(settings.port.postMessage).toHaveBeenCalledTimes(2);
  expect(f.api.scripting.executeScript).toHaveBeenCalledTimes(2);
  expect(f.session[OTHER_GRANT]).toBe(true);
  expect(f.api.permissions.remove).not.toHaveBeenCalled();
  expect(Object.keys(f.session)).toEqual([OTHER_GRANT]);

  const { nonce } = await f.register(OTHER);
  await f.connect(nonce);
  expect(f.host.serve).toHaveBeenCalledOnce();
  expect(await tabsToReload(f)).toBe(0);
  expect(settings.port.postMessage).toHaveBeenCalledTimes(3);
});

it("answers only wallet pages on the Settings port, and tells none after it closed", async () => {
  const f = fixture();
  const website = widgetPort(
    { id: "moksha", url: `${SITE}/`, frameId: 0, tab: { id: 1 } },
    "moksha-sites",
  );
  f.accept(website.port);
  expect(website.port.disconnect).toHaveBeenCalledOnce();
  const settings = f.openSettings();
  const closed = f.openSettings();
  expect(settings.port.postMessage).toHaveBeenCalledWith({
    type: "moksha-sites-changed",
  });
  closed.drop();
  settings.port.postMessage.mockClear();
  closed.port.postMessage.mockClear();
  await vi.waitFor(() => expect(f.api.tabs.query).toHaveBeenCalled());
  f.api.tabs.query.mockResolvedValue([{ id: 1, windowId: 7, url: SITE }]);
  f.api.scripting.executeScript.mockRejectedValue(new Error("No access"));
  await f.setSite(true);
  await vi.waitFor(() =>
    expect(settings.port.postMessage).toHaveBeenCalledOnce(),
  );
  expect(closed.port.postMessage).not.toHaveBeenCalled();
  expect(website.port.postMessage).not.toHaveBeenCalled();
});

it("asks to reload a private window's page in the row of its site, and reports no origin", async () => {
  const f = fixture();
  await f.grantHost(`${OTHER}/*`);
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: `${OTHER}/offer`, incognito: true },
  ]);
  f.api.scripting.executeScript.mockRejectedValueOnce(new Error("No access"));
  await f.setSite(true, OTHER);
  await vi.waitFor(() =>
    expect(f.reportFailure).toHaveBeenCalledWith(null, expect.any(Error)),
  );
  expect(await tabsToReload(f, OTHER)).toBe(1);
});

it("forgets a page to reload when its tab loads a page or closes, or when its site's access changes", async () => {
  const f = fixture();
  await f.grantHost(`${OTHER}/*`);
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: `${OTHER}/offer` },
    { id: 2, windowId: 7, url: `${OTHER}/other` },
    { id: 3, windowId: 7, url: `${OTHER}/third` },
  ]);
  f.api.scripting.executeScript.mockRejectedValue(new Error("No access"));
  await f.setSite(true, OTHER);
  await vi.waitFor(async () => expect(await tabsToReload(f)).toBe(3));
  f.loadTab(1);
  expect(await tabsToReload(f)).toBe(2);
  f.navigateTab(2, `${OTHER}/next`);
  expect(await tabsToReload(f)).toBe(2);
  f.loadTab(2);
  expect(await tabsToReload(f)).toBe(1);
  f.closeTab(3);
  expect(await tabsToReload(f)).toBe(0);

  await f.setSite(true, OTHER);
  await vi.waitFor(async () => expect(await tabsToReload(f)).toBe(3));
  await f.setSite(false, OTHER);
  expect(await tabsToReload(f)).toBe(0);
  f.hostAccess.add(`${OTHER}/*`);
  f.api.scripting.executeScript.mockResolvedValue([]);
  await f.setSite(true, OTHER);
  await vi.waitFor(() =>
    expect(f.api.scripting.executeScript).toHaveBeenCalledTimes(9),
  );
  expect(await tabsToReload(f)).toBe(0);
});

it("keeps no marks of tab changes while no attach runs", async () => {
  const f = fixture();
  await vi.waitFor(() => expect(f.api.tabs.query).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve));
  const marked = vi.spyOn(Map.prototype, "set");
  try {
    for (let id = 1; id <= 100; id++) {
      f.loadTab(id);
      f.closeTab(id);
    }
    expect(marked).not.toHaveBeenCalled();
  } finally {
    marked.mockRestore();
  }
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: `${SITE}/offer` },
  ]);
  f.api.scripting.executeScript.mockRejectedValue(new Error("No access"));
  await f.setSite(true, SITE);
  await vi.waitFor(async () => expect(await tabsToReload(f, SITE)).toBe(1));
});

function heldAttaches(f: Fixture) {
  const fail: (() => void)[] = [];
  f.api.scripting.executeScript.mockImplementation(
    () =>
      new Promise((_resolve, reject) =>
        fail.push(() => reject(new Error("No access"))),
      ),
  );
  return fail;
}

it("asks no reload for a tab that closed or loaded a page, or whose widget connected, while the widget attached", async () => {
  const f = fixture();
  await f.grantHost(`${OTHER}/*`);
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: `${OTHER}/offer` },
    { id: 2, windowId: 7, url: `${OTHER}/other` },
    { id: 3, windowId: 7, url: `${OTHER}/third` },
    { id: 4, windowId: 7, url: `${OTHER}/fourth` },
    { id: 5, windowId: 7, url: `${OTHER}/fifth` },
  ]);
  const fail = heldAttaches(f);
  await f.setSite(true, OTHER);
  await vi.waitFor(() => expect(fail).toHaveLength(5));
  f.closeTab(1);
  f.loadTab(2);
  f.navigateTab(3, `${OTHER}/third#next`);
  const fourth = { tab: { id: 4 } };
  await f.connect((await f.register(OTHER, fourth)).nonce, fourth);
  expect(f.host.serve).toHaveBeenCalledOnce();
  fail.forEach((reject) => reject());
  await vi.waitFor(() => expect(f.reportFailure).toHaveBeenCalledTimes(5));
  expect(await tabsToReload(f)).toBe(2);
  f.loadTab(3);
  f.loadTab(5);
  expect(await tabsToReload(f)).toBe(0);
});

it("asks no reload for a tab that loaded a page after Firefox listed it and before the listing came", async () => {
  const f = fixture();
  await f.grantHost(`${OTHER}/*`);
  let list!: () => void;
  f.api.tabs.query.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        list = () => resolve([{ id: 1, windowId: 7, url: `${OTHER}/offer` }]);
      }),
  );
  f.api.scripting.executeScript.mockRejectedValue(new Error("No access"));
  await f.setSite(true, OTHER);
  await vi.waitFor(() => expect(list).toBeDefined());
  f.loadTab(1);
  list();
  await vi.waitFor(() => expect(f.reportFailure).toHaveBeenCalledOnce());
  expect(await tabsToReload(f)).toBe(0);
});

it("asks no reload for an attach that started before the site was turned off and on", async () => {
  const f = fixture();
  await f.grantHost(`${OTHER}/*`);
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: `${OTHER}/offer` },
  ]);
  const fail = heldAttaches(f);
  await f.setSite(true, OTHER);
  await vi.waitFor(() => expect(fail).toHaveLength(1));
  await f.setSite(false, OTHER);
  f.hostAccess.add(`${OTHER}/*`);
  f.api.scripting.executeScript.mockResolvedValue([]);
  await f.setSite(true, OTHER);
  await vi.waitFor(() =>
    expect(f.api.scripting.executeScript).toHaveBeenCalledTimes(2),
  );
  fail[0]();
  await vi.waitFor(() => expect(f.reportFailure).toHaveBeenCalledOnce());
  expect(await tabsToReload(f)).toBe(0);
});

it("keeps the reload request of a newer attach when an older attach of the tab fails later", async () => {
  const f = fixture();
  await f.grantHost(`${OTHER}/*`);
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: `${OTHER}/offer` },
  ]);
  const fail = heldAttaches(f);
  await f.setSite(true, OTHER);
  await vi.waitFor(() => expect(fail).toHaveLength(1));
  await f.setSite(true, OTHER);
  await vi.waitFor(() => expect(fail).toHaveLength(2));
  fail[1]();
  await vi.waitFor(async () => expect(await tabsToReload(f)).toBe(1));
  fail[0]();
  await vi.waitFor(() => expect(f.reportFailure).toHaveBeenCalledTimes(2));
  expect(await tabsToReload(f)).toBe(1);
});

it("asks to reload a private window's tab of a site of the build that the widget did not reach at the start", async () => {
  const f = fixture();
  await vi.waitFor(() => expect(f.api.tabs.query).toHaveBeenCalled());
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: `${SITE}/offer`, incognito: true },
  ]);
  f.api.scripting.executeScript.mockRejectedValue(new Error("No access"));
  f.restart();
  await vi.waitFor(() =>
    expect(f.reportFailure).toHaveBeenCalledWith(null, expect.any(Error)),
  );
  const sites = await f.send({ type: "moksha-list-sites" }, walletSender);
  expect(sites).toEqual([
    { origin: SITE, enabled: true, standard: true, unreachedTabs: 1 },
  ]);
});

it("asks to reload a tab that the widget did not reach when its failure cannot be kept, and logs both errors", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const f = fixture();
  await vi.waitFor(() => expect(f.api.tabs.query).toHaveBeenCalled());
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: `${SITE}/offer` },
  ]);
  f.api.scripting.executeScript.mockRejectedValue(new Error("No access"));
  const unkept = new Error("The engine module did not load");
  f.reportFailure.mockRejectedValue(unkept);
  await f.setSite(true, SITE);
  await vi.waitFor(() =>
    expect(logged).toHaveBeenCalledWith(
      new Error(
        "The swap widget did not reach the open page in tab 1. Error: No access",
      ),
      unkept,
    ),
  );
  expect(await tabsToReload(f, SITE)).toBe(1);
});

it("gives a loading tab the retry and the script, and asks no reload for it", async () => {
  const f = fixture();
  await vi.waitFor(() => expect(f.api.tabs.query).toHaveBeenCalled());
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: `${SITE}/offer`, status: "loading" },
    { id: 2, windowId: 7, url: `${SITE}/other`, status: "complete" },
  ]);
  f.api.scripting.executeScript.mockRejectedValue(new Error("No access"));
  f.api.tabs.sendMessage.mockClear();
  await f.setSite(true, SITE);
  await vi.waitFor(() => expect(f.reportFailure).toHaveBeenCalledTimes(2));
  expect(f.api.tabs.sendMessage.mock.calls.map(([id]) => id)).toEqual([1, 2]);
  expect(f.api.scripting.executeScript).toHaveBeenCalledTimes(2);
  expect(await tabsToReload(f, SITE)).toBe(1);
  f.loadTab(2);
  expect(await tabsToReload(f, SITE)).toBe(0);
});

it("admits widgets and applies access while the website failures hold a report", async () => {
  const f = fixture();
  await vi.waitFor(() => expect(f.api.tabs.query).toHaveBeenCalled());
  f.api.tabs.query.mockResolvedValue([{ id: 1, windowId: 7, url: SITE }]);
  f.api.scripting.executeScript.mockRejectedValue(new Error("No access"));
  f.reportFailure.mockReturnValue(new Promise(() => {}));
  await f.setSite(true, SITE);
  await vi.waitFor(() => expect(f.reportFailure).toHaveBeenCalledOnce());
  expect(await tabsToReload(f, SITE)).toBe(1);
  expect(await f.setSite(true, SITE)).toEqual({ ok: true });
  await vi.waitFor(() => expect(f.reportFailure).toHaveBeenCalledTimes(2));
  expect(await tabsToReload(f, SITE)).toBe(1);
  await f.connect((await f.register()).nonce);
  expect(f.host.serve).toHaveBeenCalledOnce();
  expect(await tabsToReload(f, SITE)).toBe(0);
});

it("keeps the host permission while another enabled site on that host needs it", async () => {
  const f = fixture();
  await f.grantHost(`${OTHER}/*`);
  await f.setSite(true, OTHER);
  await f.setSite(true, `${OTHER}:8443`);
  await f.setSite(false, OTHER);
  expect(f.api.permissions.remove).not.toHaveBeenCalled();
  expect([...f.scripts.keys()]).toEqual([`moksha-site:${OTHER}:8443`]);
  await f.setSite(false, `${OTHER}:8443`);
  expect(f.api.permissions.remove).toHaveBeenCalledWith({
    origins: [`${OTHER}/*`],
  });
});

it("keeps a session grant when the background page reloads", async () => {
  const f = fixture();
  await f.grantHost(`${OTHER}/*`);
  await f.setSite(true, OTHER);
  f.restart();
  await vi.waitFor(() =>
    expect(f.api.scripting.getRegisteredContentScripts).toHaveBeenCalledTimes(
      3,
    ),
  );
  expect([...f.scripts.keys()]).toEqual([`moksha-site:${OTHER}`]);
  expect(f.api.permissions.remove).not.toHaveBeenCalled();
  expect((await f.register(OTHER)).nonce).toMatch(/^[0-9a-f]{32}$/);
});

it("tells the open pages of every enabled site at startup that no widget is connected", async () => {
  const off = "https://off.test";
  const f = fixture([SITE, off]);
  await f.grantHost(`${OTHER}/*`);
  await f.setSite(true, OTHER);
  await f.setSite(false, off);
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: `${SITE}/` },
    { id: 2, windowId: 7, url: `${OTHER}/offer` },
    { id: 3, windowId: 8, url: `${SITE}/`, incognito: true },
    { id: 4, windowId: 7, url: `${off}/` },
    { id: 7, windowId: 8, url: `${off}/`, incognito: true },
    { id: 5, windowId: 7, url: "https://elsewhere.test/" },
    { id: 6, windowId: 7, url: "about:blank" },
  ]);
  f.api.tabs.sendMessage.mockImplementation(async (id) => {
    if (id !== 1 && id !== 3) throw new Error("Receiving end does not exist");
    return true;
  });
  f.api.tabs.sendMessage.mockClear();
  f.api.scripting.executeScript.mockClear();

  f.restart();
  await vi.waitFor(() =>
    expect(f.api.scripting.executeScript).toHaveBeenCalledOnce(),
  );
  expect(f.api.tabs.sendMessage.mock.calls).toEqual([
    [
      1,
      {
        type: "moksha-widget-retry",
        session: expect.stringMatching(/^[0-9a-f]{32}$/),
      },
      { frameId: 0 },
    ],
    [
      2,
      {
        type: "moksha-widget-retry",
        session: expect.stringMatching(/^[0-9a-f]{32}$/),
      },
      { frameId: 0 },
    ],
    [
      3,
      {
        type: "moksha-widget-retry",
        session: expect.stringMatching(/^[0-9a-f]{32}$/),
      },
      { frameId: 0 },
    ],
  ]);
  expect(f.api.scripting.executeScript).toHaveBeenCalledWith({
    target: { tabId: 2, frameIds: [0] },
    files: ["content.js"],
  });
});

it("names each start of the background page in its registrations and its retries", async () => {
  const f = fixture();
  const first = await f.register();
  expect(first.session).toMatch(/^[0-9a-f]{32}$/);
  f.api.tabs.query.mockResolvedValue([{ id: 1, windowId: 7, url: `${SITE}/` }]);
  f.api.tabs.sendMessage.mockResolvedValue(true);
  await f.setSite(true);
  expect(f.api.tabs.sendMessage).toHaveBeenLastCalledWith(
    1,
    { type: "moksha-widget-retry", session: first.session },
    { frameId: 0 },
  );

  f.restart();
  const second = await f.register();
  expect(second.session).not.toBe(first.session);
  await vi.waitFor(() =>
    expect(f.api.tabs.sendMessage).toHaveBeenLastCalledWith(
      1,
      { type: "moksha-widget-retry", session: second.session },
      { frameId: 0 },
    ),
  );
});

it("tells a page with too many waiting registrations when to ask again", async () => {
  const f = fixture();
  for (let tags = 0; tags < 64; tags++) await f.register();
  const busy = (await f.register()) as Record<string, unknown>;
  expect(busy).toEqual({
    session: expect.stringMatching(/^[0-9a-f]{32}$/),
    wait: expect.any(Number),
  });
  expect(busy.wait).toBeGreaterThan(0);
  expect(busy.wait).toBeLessThanOrEqual(REGISTRATION_LIFETIME_MS);
});

it("admits widgets while an open page does not answer the retry", async () => {
  const f = fixture();
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: `${SITE}/` },
    { id: 2, windowId: 7, url: `${SITE}/other` },
  ]);
  f.api.tabs.sendMessage.mockImplementation(async (id) => {
    if (id === 1) return new Promise(() => {});
    return true;
  });
  f.restart();
  await vi.waitFor(() =>
    expect(f.api.tabs.sendMessage).toHaveBeenCalledWith(
      2,
      {
        type: "moksha-widget-retry",
        session: expect.stringMatching(/^[0-9a-f]{32}$/),
      },
      { frameId: 0 },
    ),
  );
  const { nonce } = await f.register();
  await f.connect(nonce);
  expect(f.host.serve).toHaveBeenCalledOnce();

  expect(await f.setSite(true)).toEqual({ ok: true });
  const next = await f.register();
  await f.connect(next.nonce);
  await vi.waitFor(() => expect(f.host.serve).toHaveBeenCalledTimes(2));
});

it("reaches the open pages at startup also when the cleanup before it failed", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const f = fixture();
  f.api.tabs.query.mockResolvedValue([{ id: 1, windowId: 7, url: `${SITE}/` }]);
  f.api.scripting.getRegisteredContentScripts.mockRejectedValueOnce(
    new Error("The scripting API is busy"),
  );
  f.restart();
  await vi.waitFor(() =>
    expect(f.api.scripting.executeScript).toHaveBeenCalledWith({
      target: { tabId: 1, frameIds: [0] },
      files: ["content.js"],
    }),
  );
  expect(console.error).toHaveBeenCalledWith(
    new Error("The scripting API is busy"),
  );
});

it("leaves a discarded tab alone, which gets the script when it loads", async () => {
  const f = fixture();
  await vi.waitFor(() => expect(f.api.tabs.query).toHaveBeenCalled());
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: `${SITE}/`, discarded: true },
    { id: 2, windowId: 7, url: `${SITE}/` },
  ]);
  f.api.tabs.sendMessage.mockClear();
  f.restart();
  await vi.waitFor(() =>
    expect(f.api.scripting.executeScript).toHaveBeenCalledOnce(),
  );
  expect(f.api.tabs.sendMessage.mock.calls.map(([id]) => id)).toEqual([2]);
  expect(f.api.scripting.executeScript).toHaveBeenCalledWith({
    target: { tabId: 2, frameIds: [0] },
    files: ["content.js"],
  });
});

it.each([
  [
    "a used nonce",
    true,
    async (f: Fixture, nonce: string) => {
      await f.connect(nonce);
      return f.connect(nonce);
    },
  ],
  [
    "a nonce of another tab",
    false,
    (f: Fixture, nonce: string) => f.connect(nonce, { tab: { id: 2 } }),
  ],
  [
    "a frame of a tab that navigated to another website",
    false,
    (f: Fixture, nonce: string) =>
      f.connect(nonce, { tab: { id: 1, url: `${OTHER}/` } }),
  ],
  [
    "a frame of a site that was turned off",
    false,
    async (f: Fixture, nonce: string) => {
      await f.setSite(false);
      return f.connect(nonce);
    },
  ],
])(
  "tells the frame's page that it refused %s, and whether a new nonce helps",
  async (_name, retry, present) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const f = fixture();
    const { nonce } = await f.register();
    const frame = await present(f, nonce);
    await vi.waitFor(() =>
      expect(frame.port.disconnect).toHaveBeenCalledOnce(),
    );
    const tab = (frame.port.sender as { tab: { id: number } }).tab.id;
    expect(f.api.tabs.sendMessage.mock.calls).toEqual([
      [
        tab,
        { type: "moksha-widget-refused", widget: nonce, retry },
        { frameId: 0 },
      ],
    ]);
  },
);

it("tells no page about a frame that is no widget or presents no nonce", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const f = fixture();
  const { nonce } = await f.register();
  const notWidget = await f.connect(nonce, { frameId: 0 });
  const malformed = await f.connect("A".repeat(32));
  await vi.waitFor(() => {
    expect(notWidget.port.disconnect).toHaveBeenCalledOnce();
    expect(malformed.port.disconnect).toHaveBeenCalledOnce();
  });
  expect(f.api.tabs.sendMessage).not.toHaveBeenCalled();
});

it("gives back the host permission of a site that no grant needs at startup", async () => {
  const f = fixture([SITE], false, Promise.resolve(), [`${OTHER}/*`]);
  await vi.waitFor(() =>
    expect(f.api.permissions.remove).toHaveBeenCalledWith({
      origins: [`${OTHER}/*`],
    }),
  );
  expect(f.hostAccess.size).toBe(0);
  expect(f.scripts.size).toBe(0);
});

it("drops the grant of a site whose host permission Firefox took back, and closes its widgets", async () => {
  const f = fixture();
  await f.grantHost(`${OTHER}/*`);
  await f.setSite(true, OTHER);
  f.removeHost(`${OTHER}/*`);
  await vi.waitFor(() => expect(f.session[OTHER_GRANT]).toBe(false));
  await vi.waitFor(() => expect(f.scripts.size).toBe(0));
  expect(f.host.closeSites).toHaveBeenCalledWith({ origin: OTHER });
  await expect(f.register(OTHER)).rejects.toThrow("not enabled");
});

it("forgets a grant whose host permission went while nothing was listening", async () => {
  const f = fixture([SITE], false, Promise.resolve(), [], false, {
    [OTHER_GRANT]: true,
  });
  await vi.waitFor(() => expect(f.session[OTHER_GRANT]).toBe(false));
  expect([...f.scripts.keys()]).not.toContain(OTHER);
  await expect(f.register(OTHER)).rejects.toThrow("not enabled");
});

it.each(["moksha-list-sites", "moksha-list-open-tabs"])(
  "answers the first %s after checking grants at startup",
  async (type) => {
    const f = fixture([SITE], false, Promise.resolve(), [], false, {
      [OTHER_GRANT]: true,
    });
    f.api.scripting.getRegisteredContentScripts.mockReturnValueOnce(
      new Promise(() => {}),
    );
    f.api.tabs.query.mockResolvedValue([{ id: 1, windowId: 7, url: OTHER }]);
    expect(await f.send({ type }, walletSender)).toContainEqual(
      expect.objectContaining({ origin: OTHER, enabled: false }),
    );
  },
);

it("keeps a grant whose host permission is still held at startup", async () => {
  const f = fixture([SITE], false, Promise.resolve(), [`${OTHER}/*`], false, {
    [OTHER_GRANT]: true,
  });
  await new Promise((resolve) => setTimeout(resolve));
  expect(f.session[OTHER_GRANT]).toBe(true);
});

it("creates no grant key when Firefox removes a permission no site used", async () => {
  const f = fixture();
  f.removeHost("https://other.test/*");
  await new Promise((resolve) => setTimeout(resolve));
  expect(f.session).toEqual({});
  expect(f.host.closeSites).not.toHaveBeenCalled();
});

it("groups the open tabs of the extension tab's window kind by origin for the picker", async () => {
  const f = fixture();
  await f.grantHost(`${OTHER}/*`);
  await f.setSite(true, OTHER);
  await f.setSite(false, SITE);
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: `${OTHER}/offer?a=1#b`, title: "Swap" },
    { id: 2, windowId: 7, url: `${OTHER}/history`, title: "History" },
    { id: 3, windowId: 7, url: `${SITE}/` },
    { id: 4, windowId: 7, url: "https://new.test:8443/", title: "New" },
    { id: 5, windowId: 7, url: "http://plain.test:8080/", title: "Plain" },
    { id: 6, windowId: 7, url: "http://localhost:1423/", title: "Local" },
    { id: 7, windowId: 7, url: "about:newtab", title: "New tab" },
    { id: 8, windowId: 7, url: "moz-extension://wallet/index.html" },
    { id: 9, windowId: 7, url: "file:///tmp/page.html" },
    { id: 10, windowId: 7 },
    { id: 11, windowId: 7, url: "" },
    { id: 12, windowId: 8, url: "https://private.test/", incognito: true },
  ]);
  expect(await f.send({ type: "moksha-list-open-tabs" }, walletSender)).toEqual(
    [
      {
        origin: SITE,
        title: "",
        tabs: 1,
        enabled: false,
        standard: true,
      },
      {
        origin: "https://new.test:8443",
        title: "New",
        tabs: 1,
        enabled: false,
        standard: false,
      },
      { origin: OTHER, title: "Swap", tabs: 2, enabled: true, standard: false },
    ],
  );
  expect(
    await f.send(
      { type: "moksha-list-open-tabs" },
      { ...walletSender, tab: { id: 3, windowId: 8, incognito: true } },
    ),
  ).toEqual([
    {
      origin: "https://private.test",
      title: "",
      tabs: 1,
      enabled: false,
      standard: false,
    },
  ]);
});

it("needs no grant for a loopback site in a development build", async () => {
  const f = fixture([], true);
  expect((await f.register("http://localhost:1423/")).nonce).toMatch(
    /^[0-9a-f]{32}$/,
  );
  await f.setSite(false, "http://localhost:1423");
  expect(f.local).toEqual({ [DISABLED_SITES_KEY]: ["http://localhost:1423"] });
  expect(f.api.permissions.contains).not.toHaveBeenCalled();
  await expect(f.register("http://localhost:1423/")).rejects.toThrow(
    "disabled",
  );
});

it.each([
  ["a subframe of the page", { frameId: 4 }, {}, "top-level"],
  ["another extension", { id: "other" }, {}, "top-level"],
  ["an extension page", { tab: undefined }, {}, "top-level"],
  ["a tag of the other network", {}, { network: "mainnet" }, "another network"],
])("registers nothing for %s", async (_name, sender, message, error) => {
  const f = fixture();
  await expect(f.register(SITE, sender, message)).rejects.toThrow(error);
});

it.each([
  ["no maker", null],
  ["a maker that is not JSON", "{"],
  ["a maker with no label", JSON.stringify({ address: MAKER.address })],
  [
    "a plain-text route",
    JSON.stringify({
      ...MAKER,
      address: MAKER.address.replace("/tcp/443/wss", "/tcp/80/ws"),
    }),
  ],
  [
    "an HTTP quote URL",
    JSON.stringify({ ...MAKER, quoteUrl: "http://asb.example.org/quote" }),
  ],
  ["an oversized maker", JSON.stringify({ ...MAKER, pad: "x".repeat(5_000) })],
])("refuses %s and uses no other maker", async (_name, maker) => {
  const f = fixture();
  await expect(f.register(SITE, {}, { maker })).rejects.toThrow();
});

it("gives a loopback site no widget until the person enables it, in a build that tests the grant", async () => {
  const local = "http://127.0.0.1:1423";
  const f = fixture([SITE], true, Promise.resolve(), [], true);
  await expect(f.register(`${local}/`)).rejects.toThrow("not enabled");
  expect(await f.send({ type: "moksha-list-sites" }, walletSender)).toEqual([
    { origin: SITE, enabled: true, standard: true, unreachedTabs: 0 },
  ]);
  expect(f.session).toEqual({});
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: `${local}/`, title: "Dev site" },
  ]);
  expect(await f.send({ type: "moksha-list-open-tabs" }, walletSender)).toEqual(
    [
      {
        origin: local,
        title: "Dev site",
        tabs: 1,
        enabled: false,
        standard: false,
      },
    ],
  );
  await expect(f.setSite(true, local)).rejects.toThrow(
    "has not given the extension access",
  );
  await f.grantHost("http://127.0.0.1/*");
  await f.setSite(true, local);
  expect(f.session).toEqual({ [`moksha-site:${local}`]: true });
  expect(f.local).toEqual({});
  expect([...f.scripts.values()]).toMatchObject([
    { id: `moksha-site:${local}`, matches: ["http://127.0.0.1/*"] },
  ]);
  await vi.waitFor(() =>
    expect(f.api.scripting.executeScript).toHaveBeenCalledWith({
      target: { tabId: 1, frameIds: [0] },
      files: ["content.js"],
    }),
  );
  const { nonce } = await f.register(`${local}/`);
  const frame = await f.connect(nonce);
  expect(f.host.serve).toHaveBeenCalledWith(
    frame.port,
    expect.objectContaining({
      origin: local,
      captchaUrl: `${local}/captcha.html`,
    }),
  );
  await expect(f.register("http://127.0.0.1:1424/")).rejects.toThrow(
    "not enabled",
  );
  await f.setSite(false, local);
  expect(f.host.closeSites).toHaveBeenCalledWith({ origin: local });
  expect(f.api.permissions.remove).toHaveBeenCalledWith({
    origins: ["http://127.0.0.1/*"],
  });
});

it("accepts a loopback maker only in a development build", async () => {
  const maker = JSON.stringify({
    label: "Harness maker",
    address: `/ip4/127.0.0.1/tcp/9939/ws/p2p/${MAKER.address.split("/").at(-1)}`,
    quoteUrl: "http://127.0.0.1:9940/quote",
  });
  await expect(fixture().register(SITE, {}, { maker })).rejects.toThrow(
    "Maker routes",
  );
  const development = fixture([], true);
  const { nonce } = await development.register(
    "http://localhost:1423/",
    {},
    { maker },
  );
  expect(nonce).toMatch(/^[0-9a-f]{32}$/);
});

it("lists the standard sites enabled before any visit or settings change", async () => {
  const f = fixture();
  expect(await f.send({ type: "moksha-list-sites" }, walletSender)).toEqual([
    { origin: SITE, enabled: true, standard: true, unreachedTabs: 0 },
  ]);
});

it("keeps the switch of a site for both window kinds, across restarts, and ends its open widgets", async () => {
  const f = fixture();
  await f.setSite(false);
  expect(f.local).toEqual({ [DISABLED_SITES_KEY]: [SITE] });
  expect(f.host.closeSites).toHaveBeenCalledOnce();
  expect(f.host.closeSites).toHaveBeenCalledWith({ origin: SITE });
  await expect(f.register()).rejects.toThrow("disabled");
  await expect(
    f.register(SITE, { tab: { id: 2, incognito: true } }),
  ).rejects.toThrow("disabled");
  expect(await f.send({ type: "moksha-list-sites" }, walletSender)).toEqual([
    { origin: SITE, enabled: false, standard: true, unreachedTabs: 0 },
  ]);

  await f.setSite(true);
  expect(f.local).toEqual({ [DISABLED_SITES_KEY]: [] });
  expect(f.host.closeSites).toHaveBeenCalledOnce();
  expect((await f.register()).nonce).toMatch(/^[0-9a-f]{32}$/);
});

it("keeps both switches when two are set at once", async () => {
  const f = fixture([SITE, OTHER]);
  await Promise.all([f.setSite(false, SITE), f.setSite(false, OTHER)]);
  expect(f.local[DISABLED_SITES_KEY]).toEqual([SITE, OTHER]);
});

it("refuses a frame of a site that was turned off while the frame loaded", async () => {
  const f = fixture();
  const { nonce } = await f.register();
  await f.setSite(false);
  const frame = await f.connect(nonce);
  expect(frame.port.disconnect).toHaveBeenCalledOnce();
  expect(f.host.serve).not.toHaveBeenCalled();
});

it.each([
  ["widget.html as a page of its own", { frameId: 0 }],
  ["the wallet tab", { url: "moz-extension://wallet/index.html", frameId: 0 }],
  ["a framed wallet page", { url: "moz-extension://wallet/index.html" }],
  ["a website's frame", { url: `${SITE}/widget.html` }],
  ["another extension", { id: "other" }],
  ["a frame with no tab", { tab: undefined }],
  ["a frame of another tab", { tab: { id: 2 } }],
])("refuses the widget port of %s", async (_name, sender) => {
  const f = fixture();
  const { nonce } = await f.register();
  const frame = await f.connect(nonce, sender);
  expect(frame.port.disconnect).toHaveBeenCalledOnce();
  expect(f.host.serve).not.toHaveBeenCalled();
});

it("refuses a nonce that was used, and a first message that is no hello", async () => {
  const f = fixture();
  const { nonce } = await f.register();
  await f.connect(nonce);
  const second = await f.connect(nonce);
  expect(second.port.disconnect).toHaveBeenCalledOnce();
  expect(f.host.serve).toHaveBeenCalledOnce();

  const { nonce: other } = await f.register();
  const frame = widgetPort({
    id: "moksha",
    url: WIDGET_URL,
    frameId: 5,
    tab: { id: 1 },
  });
  f.accept(frame.port);
  frame.say({ type: "command", nonce: other });
  await vi.waitFor(() => expect(frame.port.disconnect).toHaveBeenCalledOnce());
  frame.say({ type: "hello", nonce: other });
  await new Promise((resolve) => setTimeout(resolve));
  expect(f.host.serve).toHaveBeenCalledOnce();
});

it("leaves the messages after the hello to the host", async () => {
  const f = fixture();
  const { nonce } = await f.register();
  const frame = await f.connect(nonce);
  frame.say({ type: "hello", nonce });
  frame.say({ type: "command", id: "1" });
  await new Promise((resolve) => setTimeout(resolve));
  expect(f.host.serve).toHaveBeenCalledOnce();
  expect(frame.port.disconnect).not.toHaveBeenCalled();
});

it("holds a frame until the engine has loaded, and serves none that left meanwhile", async () => {
  let loaded!: () => void;
  const f = fixture(
    [SITE],
    false,
    new Promise<void>((resolve) => (loaded = resolve)),
  );
  const port = (nonce: string) => {
    const frame = widgetPort({
      id: "moksha",
      url: `${WIDGET_URL}#${nonce}`,
      frameId: 5,
      tab: { id: 1 },
    });
    f.accept(frame.port);
    frame.say({ type: "hello", nonce });
    return frame;
  };
  const stays = port((await f.register()).nonce);
  const leaves = port((await f.register()).nonce);
  await new Promise((resolve) => setTimeout(resolve));
  expect(f.host.serve).not.toHaveBeenCalled();
  leaves.drop();
  loaded();
  await vi.waitFor(() => expect(f.host.serve).toHaveBeenCalledOnce());
  expect(f.host.serve.mock.calls[0][0]).toBe(stays.port);
});

it("leaves the ports of wallet tabs alone", () => {
  const f = fixture();
  const tab = widgetPort(walletSender, "moksha-wallet-ui");
  f.accept(tab.port);
  expect(tab.listened()).toBe(false);
  expect(tab.port.disconnect).not.toHaveBeenCalled();
});

const promptSender = {
  id: "moksha",
  url: "moz-extension://wallet/index.html?prompt",
  frameId: 0,
  tab: { id: 5, windowId: 9, incognito: false },
};

const privateWalletSender = {
  ...walletSender,
  tab: { id: 4, windowId: 8, incognito: true },
};

type OpenSiteCase = {
  sender:
    | typeof walletSender
    | typeof promptSender
    | typeof privateWalletSender;
  origin?: string;
  standard?: string[];
  development?: boolean;
  disabled?: string[];
  session?: Record<string, unknown>;
  tabs: {
    id: number;
    windowId: number;
    url: string;
    incognito?: boolean;
  }[];
  opens:
    | { focus: [tab: number, window: number] }
    | { create: object; focusWindow?: number }
    | { error: string };
};

const openTab = { id: 3, windowId: 7, url: "https://swap.test/offer" };

it.each<[string, OpenSiteCase]>([
  [
    "focuses an open tab from the wallet without opening a duplicate",
    { sender: walletSender, tabs: [openTab], opens: { focus: [3, 7] } },
  ],
  [
    "focuses an open tab from the popup window",
    { sender: promptSender, tabs: [openTab], opens: { focus: [3, 7] } },
  ],
  [
    "opens a missing known site in the wallet window",
    {
      sender: walletSender,
      tabs: [],
      opens: {
        create: { url: "https://swap.test", windowId: 7, active: true },
      },
    },
  ],
  [
    "opens a missing site from the popup window in a browser window",
    {
      sender: promptSender,
      tabs: [],
      opens: {
        create: { url: "https://swap.test", active: true },
        focusWindow: 30,
      },
    },
  ],
  [
    "refuses a site that the person never enabled, also with an open tab",
    {
      sender: walletSender,
      origin: "https://evil.test",
      tabs: [{ id: 1, windowId: 7, url: "https://evil.test/" }],
      opens: { error: "Enable this website" },
    },
  ],
  [
    "focuses the open tab of a site that the person enabled",
    {
      sender: walletSender,
      origin: "https://added.test",
      session: { "moksha-site:https://added.test": true },
      tabs: [{ id: 2, windowId: 7, url: "https://added.test/" }],
      opens: { focus: [2, 7] },
    },
  ],
  [
    "does not open a site whose grant the person took back",
    {
      sender: walletSender,
      origin: "https://added.test",
      session: { "moksha-site:https://added.test": false },
      tabs: [],
      opens: { error: "Enable this website" },
    },
  ],
  [
    "does not open a site that the person turned off, also with an open tab",
    {
      sender: walletSender,
      disabled: ["https://swap.test"],
      tabs: [
        { id: 1, windowId: 7, url: "https://swap.test/" },
        { id: 2, windowId: 8, url: "https://swap.test/", incognito: true },
      ],
      opens: { error: "Enable this website" },
    },
  ],
  [
    "focuses a tab of the private window kind for a wallet in a private window",
    {
      sender: privateWalletSender,
      tabs: [
        { id: 1, windowId: 7, url: "https://swap.test/" },
        { id: 2, windowId: 8, url: "https://swap.test/", incognito: true },
      ],
      opens: { focus: [2, 8] },
    },
  ],
  [
    "focuses a tab of the normal window kind for a wallet in a normal window",
    {
      sender: walletSender,
      tabs: [
        { id: 2, windowId: 8, url: "https://swap.test/", incognito: true },
        { id: 1, windowId: 7, url: "https://swap.test/" },
      ],
      opens: { focus: [1, 7] },
    },
  ],
  [
    "focuses a tab of the other window kind when none of the wallet's is open",
    {
      sender: walletSender,
      origin: "https://added.test",
      session: { "moksha-site:https://added.test": true },
      tabs: [
        { id: 2, windowId: 8, url: "https://added.test/", incognito: true },
      ],
      opens: { focus: [2, 8] },
    },
  ],
  [
    "opens a missing site in the private window of a wallet in a private window",
    {
      sender: privateWalletSender,
      origin: "https://added.test",
      session: { "moksha-site:https://added.test": true },
      tabs: [{ id: 1, windowId: 7, url: "https://other.test/" }],
      opens: {
        create: { url: "https://added.test", windowId: 8, active: true },
        focusWindow: 8,
      },
    },
  ],
  [
    "focuses a localhost tab of the same port",
    {
      sender: walletSender,
      origin: "http://localhost:5173",
      standard: [],
      development: true,
      tabs: [
        { id: 1, windowId: 7, url: "http://localhost:5174/" },
        { id: 2, windowId: 7, url: "http://localhost:5173/offer" },
      ],
      opens: { focus: [2, 7] },
    },
  ],
])(
  "%s",
  async (
    _name,
    {
      sender,
      origin = "https://swap.test",
      standard = ["https://swap.test"],
      development = false,
      disabled = [],
      session = {},
      tabs,
      opens,
    },
  ) => {
    const f = fixture(standard, development);
    f.local[DISABLED_SITES_KEY] = disabled;
    Object.assign(f.session, session);
    f.api.tabs.query.mockResolvedValue(tabs);
    const open = f.send({ type: "moksha-open-site", origin }, sender);

    if ("error" in opens) {
      await expect(open).rejects.toThrow(opens.error);
      expect(f.api.tabs.update).not.toHaveBeenCalled();
      expect(f.api.tabs.create).not.toHaveBeenCalled();
      return;
    }
    expect(await open).toEqual({ ok: true });
    if ("focus" in opens) {
      const [tab, window] = opens.focus;
      expect(f.api.tabs.query).toHaveBeenCalledWith({});
      expect(f.api.tabs.update).toHaveBeenCalledWith(tab, { active: true });
      expect(f.api.windows.update).toHaveBeenCalledWith(window, {
        focused: true,
      });
      expect(f.api.tabs.create).not.toHaveBeenCalled();
      return;
    }
    expect(f.api.tabs.create).toHaveBeenCalledOnce();
    expect(f.api.tabs.create).toHaveBeenCalledWith(opens.create);
    if (opens.focusWindow !== undefined) {
      expect(f.api.windows.update).toHaveBeenCalledWith(opens.focusWindow, {
        focused: true,
      });
    }
  },
);

it.each([
  ["a website", { ...walletSender, url: "https://swap.test/" }],
  [
    "a website with the same query",
    { ...walletSender, url: "https://swap.test/index.html?prompt" },
  ],
  ["another extension", { ...promptSender, id: "other" }],
  ["a framed wallet page", { ...walletSender, frameId: 3 }],
  ["a framed popup window", { ...promptSender, frameId: 3 }],
  ["a sender with no tab", { ...promptSender, tab: undefined }],
  ["the swap widget", { ...walletSender, url: WIDGET_URL, frameId: 3 }],
  [
    "the background page",
    { ...walletSender, url: "moz-extension://wallet/background.html" },
  ],
  [
    "another query on the wallet page",
    { ...walletSender, url: "moz-extension://wallet/index.html?other" },
  ],
  [
    "a longer popup query",
    { ...walletSender, url: "moz-extension://wallet/index.html?prompt&x=1" },
  ],
])("refuses to open a site for %s, and says so", async (_name, sender) => {
  const f = fixture(["https://swap.test"]);
  f.api.tabs.query.mockResolvedValue([
    { id: 3, windowId: 7, url: "https://swap.test/offer" },
  ]);
  await expect(
    f.send({ type: "moksha-open-site", origin: "https://swap.test" }, sender),
  ).rejects.toThrow("Only the extension's wallet");
  expect(f.api.tabs.update).not.toHaveBeenCalled();
  expect(f.api.tabs.create).not.toHaveBeenCalled();
  expect(await f.send({ type: "moksha-list-sites" }, sender)).toBeUndefined();
  expect(
    await f.send(
      { type: "moksha-set-site", origin: "https://swap.test", enabled: false },
      sender,
    ),
  ).toBeUndefined();
  expect(f.session).toEqual({});
  expect(f.local).toEqual({});
  expect(f.host.closeSites).not.toHaveBeenCalled();
});

it("shares simultaneous website opens and lets both callers retry a failure", async () => {
  const f = fixture();
  const open = (id: number) =>
    f.send(
      { type: "moksha-open-site", origin: SITE },
      { ...walletSender, tab: { id, windowId: 7 } },
    );
  f.api.tabs.create.mockRejectedValueOnce(new Error("Window closed"));
  const results = await Promise.allSettled([open(3), open(4)]);
  expect(results).toEqual([
    { status: "rejected", reason: new Error("Window closed") },
    { status: "rejected", reason: new Error("Window closed") },
  ]);
  expect(f.api.tabs.create).toHaveBeenCalledOnce();
  expect(await Promise.all([open(3), open(4)])).toEqual([
    { ok: true },
    { ok: true },
  ]);
  expect(f.api.tabs.create).toHaveBeenCalledTimes(2);
  expect(f.api.windows.update).toHaveBeenCalledOnce();
});

it("keeps simultaneous website opens separate by origin and window kind", async () => {
  const f = fixture([SITE, OTHER]);
  const open = (origin: string, incognito: boolean) =>
    f.send(
      { type: "moksha-open-site", origin },
      { ...walletSender, tab: { id: 3, windowId: incognito ? 8 : 7, incognito } },
    );
  await Promise.all([open(SITE, true), open(SITE, false), open(OTHER, false)]);
  expect(f.api.tabs.create).toHaveBeenCalledTimes(3);
});

it("focuses a new Chrome tab while the website is still loading", async () => {
  const f = fixture();
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: "", pendingUrl: OTHER + "/", status: "loading" },
    { id: 2, windowId: 7, url: "", pendingUrl: SITE + "/", status: "loading" },
  ]);
  await f.send({ type: "moksha-open-site", origin: SITE }, walletSender);
  expect(f.api.tabs.update).toHaveBeenCalledWith(2, { active: true });
  expect(f.api.tabs.create).not.toHaveBeenCalled();
});

it("prefers an open swap over a pending Chrome tab", async () => {
  const f = fixture();
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: "", pendingUrl: SITE + "/", status: "loading" },
    { id: 2, windowId: 7, url: SITE + "/offer" },
  ]);
  await f.send({ type: "moksha-open-site", origin: SITE }, walletSender);
  expect(f.api.tabs.update).toHaveBeenCalledWith(2, { active: true });
});

it("opens the website again after Escape stops Chrome's first navigation", async () => {
  const f = fixture();
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: "", pendingUrl: SITE + "/", status: "complete" },
  ]);
  await f.send({ type: "moksha-open-site", origin: SITE }, walletSender);
  expect(f.api.tabs.update).not.toHaveBeenCalled();
  expect(f.api.tabs.create).toHaveBeenCalledWith({
    url: SITE,
    windowId: 7,
    active: true,
  });
});

it("skips tabs leaving the website but keeps same-site navigations", async () => {
  const f = fixture();
  const tab = { windowId: 7, url: SITE + "/", status: "loading" } as const;
  f.api.tabs.query.mockResolvedValue([
    { ...tab, id: 1, pendingUrl: OTHER + "/" },
    { ...tab, id: 2, pendingUrl: SITE + "/offer" },
  ]);
  await f.send({ type: "moksha-open-site", origin: SITE }, walletSender);
  expect(f.api.tabs.update).toHaveBeenCalledWith(2, { active: true });
  expect(f.api.tabs.create).not.toHaveBeenCalled();
});

it("keeps a shared grant without recording a private visit", async () => {
  const f = fixture();
  await f.grantHost(`${OTHER}/*`);
  await f.setSite(true, OTHER);
  const sender = { tab: { id: 2, incognito: true } };
  await f.register(SITE, sender);
  await f.register(OTHER, sender);
  f.closeTab(2);
  expect(f.session).toEqual({ [OTHER_GRANT]: true });
  expect((await f.register(OTHER, sender)).nonce).toBeTruthy();
});

it("lists a private loopback site only while its tabs are open", async () => {
  const f = fixture([], true);
  const origin = "http://localhost:1423";
  const list = () => f.send({ type: "moksha-list-sites" }, walletSender);
  const settings = f.openSettings();
  for (const id of [1, 2]) {
    const sender = { tab: { id, incognito: true } };
    await f.connect((await f.register(origin, sender)).nonce, sender);
    await vi.waitFor(() => expect(f.host.serve).toHaveBeenCalledTimes(id));
  }
  expect(await list()).toEqual([expect.objectContaining({ origin })]);
  f.closeTab(1);
  expect(await list()).toHaveLength(1);
  settings.port.postMessage.mockClear();
  f.loadTab(2);
  expect(await list()).toEqual([]);
  expect(settings.port.postMessage).toHaveBeenCalled();
  expect(f.session).toEqual({});
});

it("keeps an explicit switch after a private loopback tab closes", async () => {
  const f = fixture([], true);
  const origin = "http://localhost:1423";
  const sender = { tab: { id: 2, incognito: true } };
  await f.register(origin, sender);
  await f.setSite(false, origin);
  f.closeTab(2);
  expect(await f.send({ type: "moksha-list-sites" }, walletSender)).toEqual([
    expect.objectContaining({ origin, enabled: false }),
  ]);
  expect(f.session).toEqual({});
});

it("skips a closed tab even if its widget disconnects after engine startup", async () => {
  let loaded!: () => void;
  const f = fixture(
    [SITE],
    true,
    new Promise<void>((resolve) => (loaded = resolve)),
  );
  const origin = "http://localhost:1423";
  const tab = { id: 2, incognito: true };
  const { nonce } = await f.register(origin, { tab });
  const frame = widgetPort({
    id: "moksha",
    url: `${WIDGET_URL}#${nonce}`,
    frameId: 5,
    tab,
  });
  f.accept(frame.port);
  frame.say({ type: "hello", nonce });
  const other = f.connect((await f.register()).nonce);
  f.closeTab(2);
  loaded();
  const survivor = await other;
  await vi.waitFor(() => expect(f.host.serve).toHaveBeenCalledWith(
    survivor.port,
    expect.objectContaining({ origin: SITE }),
  ));
  frame.drop();
  expect(f.host.serve).toHaveBeenCalledOnce();
  expect(await f.send({ type: "moksha-list-sites" }, walletSender)).toEqual([
    expect.objectContaining({ origin: SITE }),
  ]);
});

it("forgets unclaimed widget registrations only for the closed tab", async () => {
  const f = fixture();
  const sender = { tab: { id: 2, incognito: true } };
  const first = await f.register(SITE, sender);
  const second = await f.register(SITE, sender);
  const other = await f.register();
  f.closeTab(2);

  for (const { nonce } of [first, second]) {
    const frame = await f.connect(nonce, sender);
    expect(frame.port.disconnect).toHaveBeenCalledOnce();
  }
  expect(f.host.serve).not.toHaveBeenCalled();
  await f.connect(other.nonce);
  expect(f.host.serve).toHaveBeenCalledOnce();
});

it("cancels pending widget registrations only for the closed tab", async () => {
  const f = fixture();
  const sender = { tab: { id: 2, incognito: true } };
  const first = f.register(SITE, sender);
  const second = f.register(SITE, sender);
  const other = f.register();
  f.closeTab(2);

  for (const pending of [first, second])
    await expect(pending).rejects.toThrow("tab closed");
  await f.connect((await other).nonce);
  expect(f.host.serve).toHaveBeenCalledTimes(1);
});

it("checks for tab closure after recording a site visit", async () => {
  const f = fixture();
  vi.spyOn(f.api.storage.session, "set").mockImplementationOnce(async () => {
    f.closeTab(1);
  });
  await expect(f.register()).rejects.toThrow("tab closed");
});

it("injects on return to a page cached before its site was granted", async () => {
  const f = fixture();
  const url = OTHER + "/offer";
  f.loadTab(1, url);
  await f.grantHost(OTHER + "/*");
  await f.setSite(true, OTHER);

  f.loadTab(1, SITE);
  f.loadTab(1, OTHER + ":8443/offer");
  f.navigateTab(1, url + "#details");
  f.loadTab(1, url);
  expect(f.api.scripting.executeScript.mock.calls).toEqual([
    [{ target: { tabId: 1, frameIds: [0] }, files: ["content.js"] }],
  ]);
  expect(f.api.tabs.sendMessage).not.toHaveBeenCalled();

  await f.setSite(false, OTHER);
  f.loadTab(1, url);
  expect(f.api.scripting.executeScript).toHaveBeenCalledOnce();
});

it("keeps only the latest navigation while injecting into each tab", async () => {
  const f = fixture();
  await f.grantHost(OTHER + "/*");
  await f.setSite(true, OTHER);
  const inject = f.api.scripting.executeScript;

  for (const id of [1, 2, 3]) {
    for (let i = 0; i < 100; i++) f.loadTab(id, OTHER + "/" + i);
  }
  f.closeTab(2);
  f.loadTab(3, SITE);
  expect(inject).toHaveBeenCalledTimes(3);
  await vi.waitFor(() => expect(inject).toHaveBeenCalledTimes(4));
  expect(inject).toHaveBeenLastCalledWith({
    target: { tabId: 1, frameIds: [0] },
    files: ["content.js"],
  });
});

it("drops a queued injection when the user revokes access", async () => {
  const f = fixture();
  await f.grantHost(OTHER + "/*");
  await f.setSite(true, OTHER);
  let release!: () => void;
  const held = new Promise<[]>((resolve) => {
    release = () => resolve([]);
  });
  const inject = f.api.scripting.executeScript.mockReturnValueOnce(held);
  f.loadTab(1, OTHER);
  f.loadTab(1, OTHER + "/back");
  await f.setSite(false, OTHER);
  release();
  await new Promise((resolve) => setTimeout(resolve));
  expect(inject).toHaveBeenCalledOnce();
});

async function missedPage() {
  const f = fixture();
  await f.grantHost(OTHER + "/*");
  f.api.tabs.query.mockResolvedValue([{ id: 1, windowId: 7, url: OTHER }]);
  f.api.scripting.executeScript.mockRejectedValue(new Error("No access"));
  await f.setSite(true, OTHER);
  await vi.waitFor(async () => expect(await tabsToReload(f)).toBe(1));
  return f;
}

it("keeps the reload hint across Chrome history updates until injection succeeds", async () => {
  const f = await missedPage();
  const settings = f.openSettings();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  f.loadTab(1, OTHER + "/changed");
  await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
  warn.mockRestore();
  expect(await tabsToReload(f)).toBe(1);
  expect(settings.port.postMessage).toHaveBeenCalledOnce();

  f.api.scripting.executeScript.mockResolvedValue([]);
  f.loadTab(1, OTHER + "/next");
  await vi.waitFor(async () => expect(await tabsToReload(f)).toBe(0));
  expect(settings.port.postMessage).toHaveBeenCalledTimes(2);
});

it("keeps the reload hint when only a superseded injection succeeds", async () => {
  const f = await missedPage();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  f.api.scripting.executeScript.mockResolvedValueOnce([]);
  f.loadTab(1, OTHER + "/first");
  f.loadTab(1, OTHER + "/second");
  await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
  warn.mockRestore();
  expect(await tabsToReload(f)).toBe(1);
  f.loadTab(1, SITE);
  expect(await tabsToReload(f)).toBe(0);
});

it("keeps the reload hint from a newer grant after an old injection succeeds", async () => {
  const f = await missedPage();
  let release!: () => void;
  f.api.scripting.executeScript.mockImplementationOnce(
    () => new Promise((resolve) => (release = () => resolve([]))),
  );
  f.loadTab(1, OTHER + "/changed");
  await f.setSite(false, OTHER);
  expect(await tabsToReload(f)).toBe(0);
  await f.grantHost(OTHER + "/*");
  await f.setSite(true, OTHER);
  await vi.waitFor(async () => expect(await tabsToReload(f)).toBe(1));
  release();
  await new Promise((resolve) => setTimeout(resolve));
  expect(await tabsToReload(f)).toBe(1);
});

it.each([true, false])(
  "keeps a failed attach across Chrome history changes (attach fails first: %s)",
  async (attachFirst) => {
    const f = fixture();
    await f.grantHost(OTHER + "/*");
    f.api.tabs.query.mockResolvedValue([{ id: 1, windowId: 7, url: OTHER }]);
    const fail = heldAttaches(f);
    await f.setSite(true, OTHER);
    await vi.waitFor(() => expect(fail).toHaveLength(1));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    f.loadTab(1, OTHER + "/edit");
    expect(await tabsToReload(f)).toBe(0);
    if (attachFirst) {
      fail[0]();
      await vi.waitFor(() => expect(f.reportFailure).toHaveBeenCalledOnce());
      fail[1]();
    } else {
      fail[1]();
      await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
      fail[0]();
    }
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledOnce();
      expect(f.reportFailure).toHaveBeenCalledOnce();
    });
    warn.mockRestore();
    expect(await tabsToReload(f)).toBe(1);
  },
);

it("forgets a pending attach when Chrome injects the widget on navigation", async () => {
  const f = fixture();
  await f.grantHost(OTHER + "/*");
  f.api.tabs.query.mockResolvedValue([{ id: 1, windowId: 7, url: OTHER }]);
  const fail = heldAttaches(f);
  await f.setSite(true, OTHER);
  await vi.waitFor(() => expect(fail).toHaveLength(1));
  f.api.scripting.executeScript.mockResolvedValue([]);
  f.loadTab(1, OTHER + "/edit");
  await vi.waitFor(() => expect(f.api.scripting.executeScript).toHaveBeenCalledTimes(2));
  fail[0]();
  await vi.waitFor(() => expect(f.reportFailure).toHaveBeenCalledOnce());
  expect(await tabsToReload(f)).toBe(0);
});

it("ignores a late reload request after the browser revokes site access", async () => {
  const f = fixture();
  await f.grantHost(OTHER + "/*");
  f.api.tabs.query.mockResolvedValue([{ id: 1, windowId: 7, url: OTHER }]);
  const fail = heldAttaches(f);
  await f.setSite(true, OTHER);
  await vi.waitFor(() => expect(fail).toHaveLength(1));
  f.removeHost(OTHER + "/*");
  await vi.waitFor(() => expect(f.scripts.size).toBe(0));
  const settings = f.openSettings();
  settings.port.postMessage.mockClear();
  fail[0]();
  await vi.waitFor(() => expect(f.reportFailure).toHaveBeenCalledOnce());
  expect(settings.port.postMessage).not.toHaveBeenCalled();
  expect(await tabsToReload(f)).toBe(0);
});

it("shows a failed attach only on pages still missing the content script", async () => {
  const f = await missedPage();
  const settings = f.openSettings();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  f.api.tabs.sendMessage.mockResolvedValueOnce(true);
  f.loadTab(1, OTHER + "/empty");
  await vi.waitFor(async () => expect(await tabsToReload(f)).toBe(0));
  expect(f.api.tabs.sendMessage).toHaveBeenLastCalledWith(
    1,
    { type: "moksha-content-present" },
    { frameId: 0 },
  );
  f.loadTab(1, OTHER + "/offer");
  await vi.waitFor(async () => expect(await tabsToReload(f)).toBe(1));
  expect(settings.port.postMessage).toHaveBeenCalledTimes(3);
  expect(warn).toHaveBeenCalledTimes(2);
  warn.mockRestore();
});

it("ignores a content script answer after a newer navigation", async () => {
  const f = await missedPage();
  const settings = f.openSettings();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  let answer!: () => void;
  f.api.tabs.sendMessage.mockImplementationOnce(
    () => new Promise((resolve) => (answer = () => resolve(true))),
  );
  f.loadTab(1, OTHER + "/empty");
  await vi.waitFor(() => expect(answer).toBeDefined());
  f.loadTab(1, OTHER + "/offer");
  answer();
  await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
  expect(await tabsToReload(f)).toBe(1);
  expect(settings.port.postMessage).toHaveBeenCalledOnce();
  warn.mockRestore();
});

it.each([false, true])("restores the reload hint on Back after injection (widget: %s)", async (widget) => {
  const f = await missedPage();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  f.api.scripting.executeScript.mockResolvedValueOnce([]);
  f.loadTab(1, OTHER + "/empty");
  await vi.waitFor(async () => expect(await tabsToReload(f)).toBe(0));
  if (widget) {
    await f.connect((await f.register(OTHER)).nonce);
    expect(f.host.serve).toHaveBeenCalledOnce();
  }
  f.loadTab(1, OTHER + "/offer");
  await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
  warn.mockRestore();
  expect(await tabsToReload(f)).toBe(1);
});

it("restores the reload hint on Back when the original attach fails after widget service", async () => {
  const f = fixture();
  await f.grantHost(OTHER + "/*");
  f.api.tabs.query.mockResolvedValue([{ id: 1, windowId: 7, url: OTHER }]);
  const fail = heldAttaches(f);
  await f.setSite(true, OTHER);
  await vi.waitFor(() => expect(fail).toHaveLength(1));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  f.api.scripting.executeScript.mockResolvedValueOnce([]);
  f.loadTab(1, OTHER + "/empty");
  await f.connect((await f.register(OTHER)).nonce);
  expect(f.host.serve).toHaveBeenCalledOnce();
  fail[0]();
  await vi.waitFor(() => expect(f.reportFailure).toHaveBeenCalledOnce());
  expect(await tabsToReload(f)).toBe(0);
  f.api.scripting.executeScript.mockRejectedValue(new Error("No access"));
  f.loadTab(1, OTHER + "/offer");
  await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
  warn.mockRestore();
  expect(await tabsToReload(f)).toBe(1);
});

it.each([false, true])(
  "ignores negative checks after a widget connects (queued navigation: %s)",
  async (queued) => {
    const f = await missedPage();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let answer!: () => void;
    f.api.tabs.sendMessage.mockImplementationOnce(
      () => new Promise((resolve) => (answer = () => resolve(false))),
    );
    f.loadTab(1, OTHER + "/empty");
    await vi.waitFor(() => expect(answer).toBeDefined());
    if (queued) f.loadTab(1, OTHER + "/widget");
    await f.connect((await f.register(OTHER)).nonce);
    expect(f.host.serve).toHaveBeenCalledOnce();
    expect(await tabsToReload(f)).toBe(0);
    answer();
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(queued ? 2 : 1));
    expect(await tabsToReload(f)).toBe(0);
    f.loadTab(1, OTHER + "/offer");
    await vi.waitFor(async () => expect(await tabsToReload(f)).toBe(1));
    warn.mockRestore();
  },
);

it("notifies Settings once when a private loopback widget clears a reload hint", async () => {
  const f = fixture([], true);
  const origin = "http://localhost:1423";
  const sender = { tab: { id: 1, incognito: true } };
  f.api.tabs.query.mockResolvedValue([
    { ...sender.tab, windowId: 7, url: origin + "/" },
  ]);
  f.api.scripting.executeScript.mockRejectedValue(new Error("No access"));
  await vi.waitFor(async () => expect(await tabsToReload(f, origin)).toBe(1));
  const settings = f.openSettings();
  settings.port.postMessage.mockClear();
  await f.connect((await f.register(origin, sender)).nonce, sender);
  expect(await tabsToReload(f, origin)).toBe(0);
  expect(settings.port.postMessage).toHaveBeenCalledOnce();
  expect(f.session).toEqual({});
});

it("restores the reload hint on Back when each load starts without a URL", async () => {
  const f = await missedPage();
  const settings = f.openSettings();
  settings.port.postMessage.mockClear();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  f.api.scripting.executeScript.mockClear();
  f.api.scripting.executeScript.mockResolvedValueOnce([]);
  f.loadTab(1);
  expect(await tabsToReload(f)).toBe(0);
  f.loadTab(1, OTHER + "/empty");
  f.finishTab(1);
  await vi.waitFor(() =>
    expect(f.api.scripting.executeScript).toHaveBeenCalledOnce(),
  );
  expect(await tabsToReload(f)).toBe(0);
  expect(settings.port.postMessage).toHaveBeenCalledOnce();

  f.loadTab(1);
  f.loadTab(1, OTHER + "/");
  await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
  warn.mockRestore();
  expect(await tabsToReload(f)).toBe(1);
  expect(f.api.scripting.executeScript).toHaveBeenCalledTimes(2);
  expect(settings.port.postMessage).toHaveBeenCalledTimes(2);
});

it.each([true, false])(
  "checks the page when a load ends without a URL (script: %s)",
  async (script) => {
    const f = await missedPage();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    if (script) f.api.scripting.executeScript.mockResolvedValue([]);
    f.loadTab(1);
    expect(await tabsToReload(f)).toBe(0);
    f.api.scripting.executeScript.mockClear();
    f.finishTab(1);
    await vi.waitFor(async () =>
      expect(await tabsToReload(f)).toBe(script ? 0 : 1),
    );
    expect(f.api.scripting.executeScript).toHaveBeenCalledOnce();
    f.finishTab(1);
    expect(f.api.scripting.executeScript).toHaveBeenCalledOnce();
    warn.mockRestore();
  },
);

it("ignores an injection that fails after the next load starts without a URL", async () => {
  const f = await missedPage();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const fail = heldAttaches(f);
  f.loadTab(1, OTHER + "/changed");
  await vi.waitFor(() => expect(fail).toHaveLength(1));
  f.loadTab(1);
  fail[0]();
  await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
  expect(await tabsToReload(f)).toBe(0);
  f.api.scripting.executeScript.mockResolvedValue([]);
  f.loadTab(1, OTHER + "/next");
  await vi.waitFor(() => expect(fail).toHaveLength(1));
  expect(await tabsToReload(f)).toBe(0);
  warn.mockRestore();
});

it.each([true, false])(
  "keeps the reload request of a site of the build until its page has the script (reload: %s)",
  async (reload) => {
    const f = fixture();
    f.api.tabs.query.mockResolvedValue([{ id: 1, windowId: 7, url: SITE }]);
    f.api.scripting.executeScript.mockRejectedValue(new Error("No access"));
    await vi.waitFor(async () => expect(await tabsToReload(f, SITE)).toBe(1));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const load = () => {
      if (reload) {
        f.loadTab(1);
        f.finishTab(1);
      } else f.loadTab(1, SITE + "/changed");
    };
    load();
    await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
    expect(await tabsToReload(f, SITE)).toBe(1);
    f.api.scripting.executeScript.mockResolvedValue([]);
    load();
    await vi.waitFor(async () => expect(await tabsToReload(f, SITE)).toBe(0));
    f.api.scripting.executeScript.mockClear();
    f.loadTab(2, SITE + "/other");
    expect(f.api.scripting.executeScript).not.toHaveBeenCalled();
    warn.mockRestore();
  },
);

it("keeps a queued injection when the next load stops without a URL", async () => {
  const f = fixture();
  await f.grantHost(OTHER + "/*");
  await f.setSite(true, OTHER);
  const settle: (() => void)[] = [];
  f.api.scripting.executeScript.mockClear();
  f.api.scripting.executeScript.mockImplementation(
    () => new Promise((resolve) => settle.push(() => resolve([]))),
  );
  f.loadTab(2, OTHER + "/first");
  f.loadTab(2, OTHER + "/cached");
  f.loadTab(2);
  f.finishTab(2);
  settle[0]();
  await vi.waitFor(() => expect(settle).toHaveLength(2));
});
