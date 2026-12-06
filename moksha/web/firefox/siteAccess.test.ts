import { expect, it, vi } from "vitest";
import {
  createWidgetRegistry,
  installSiteAccess,
  REGISTRATION_LIFETIME_MS,
  siteOrigin,
} from "../firefox/site-access";
import { DISABLED_SITES_KEY, hostPattern } from "../firefox/site-policy";

const SITE = "https://demo-mainnet.eigenwallet.org";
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
) {
  const session: Record<string, unknown> = {};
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
      getAll: vi.fn(
        async (_options: object): Promise<{ id: number; incognito: boolean }[]> =>
          [],
      ),
      create: vi.fn(async (_options: object) => ({ id: 40 })),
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
  const setSite = (enabled: boolean, privateWindow = false, origin = SITE) =>
    send(
      { type: "moksha-set-site", origin, privateWindow, enabled },
      walletSender,
    );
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
    loadTab: (id: number) => {
      for (const fn of tabsUpdated) fn(id, { status: "loading" });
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
const OTHER_GRANT = `moksha-site:normal:${OTHER}`;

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
  expect(f.session).toEqual({
    [`moksha-site-seen:normal:${SITE}`]: {
      origin: SITE,
      privateWindow: false,
    },
  });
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
      await f.send(
        {
          type: "moksha-set-site",
          origin,
          privateWindow: false,
          enabled: true,
        },
        website,
      ),
    ).toBeUndefined();
    expect(
      await f.send({ type: "moksha-list-open-tabs" }, website),
    ).toBeUndefined();
    await expect(f.setSite(true, false, origin)).rejects.toThrow(refusal);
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
  await expect(f.setSite(true, false, "http://plain.example")).rejects.toThrow(
    "Only an HTTPS website",
  );
  f.session["moksha-site:normal:http://plain.example"] = true;
  await expect(f.register("http://plain.example")).rejects.toThrow(
    "not enabled",
  );
});

it("gives an enabled site outside the list a widget like a listed site, for its window kind", async () => {
  const f = fixture();
  await f.grantHost(`${OTHER}/*`);
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: `${OTHER}/offer` },
    { id: 2, windowId: 8, url: `${OTHER}/offer`, incognito: true },
    { id: 3, windowId: 7, url: "https://other.test/" },
  ]);
  expect(await f.setSite(true, false, OTHER)).toEqual({ ok: true });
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
    expect(f.api.scripting.executeScript).toHaveBeenCalledOnce(),
  );
  expect(f.api.scripting.executeScript).toHaveBeenCalledWith({
    target: { tabId: 1, frameIds: [0] },
    files: ["content.js"],
  });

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
    {
      origin: SITE,
      privateWindow: false,
      enabled: true,
      standard: true,
      unreachedTabs: 0,
    },
    {
      origin: OTHER,
      privateWindow: false,
      enabled: true,
      standard: false,
      unreachedTabs: 0,
    },
  ]);
  await expect(
    f.register(OTHER, { tab: { id: 2, incognito: true } }),
  ).rejects.toThrow("not enabled");
  await expect(f.register(`${OTHER}:8443`)).rejects.toThrow("not enabled");
});

it("closes the widgets of a site that the Settings turn off, and gives its host back", async () => {
  const f = fixture();
  await f.grantHost(`${OTHER}/*`);
  await f.setSite(true, false, OTHER);
  const { nonce } = await f.register(OTHER);
  await f.setSite(false, false, OTHER);
  expect(f.host.closeSites).toHaveBeenCalledOnce();
  expect(f.host.closeSites).toHaveBeenCalledWith({
    origin: OTHER,
    privateWindow: false,
  });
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
    privateWindow: false,
    enabled: false,
    standard: false,
    unreachedTabs: 0,
  });
  await expect(f.setSite(true, false, OTHER)).rejects.toThrow(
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
    await f.setSite(true, false, OTHER);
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
    const off = f.setSite(false, false, origin);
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
  await f.setSite(true, false, OTHER);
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
  await expect(f.setSite(true, false, OTHER)).rejects.toThrow(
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

async function tabsToReload(f: Fixture, origin = OTHER, privateWindow = false) {
  const sites = (await f.send({ type: "moksha-list-sites" }, walletSender)) as {
    origin: string;
    privateWindow: boolean;
    unreachedTabs: number;
  }[];
  return sites.find(
    (site) => site.origin === origin && site.privateWindow === privateWindow,
  )?.unreachedTabs;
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
  expect(await f.setSite(true, false, OTHER)).toEqual({ ok: true });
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

it("asks to reload a private window's page in its private row only, and reports no origin", async () => {
  const f = fixture();
  await f.grantHost(`${OTHER}/*`);
  await f.setSite(true, false, OTHER);
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: `${OTHER}/offer`, incognito: true },
  ]);
  f.api.scripting.executeScript.mockRejectedValueOnce(new Error("No access"));
  await f.setSite(true, true, OTHER);
  await vi.waitFor(() =>
    expect(f.reportFailure).toHaveBeenCalledWith(null, expect.any(Error)),
  );
  expect(await tabsToReload(f, OTHER, true)).toBe(1);
  expect(await tabsToReload(f, OTHER, false)).toBe(0);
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
  await f.setSite(true, false, OTHER);
  await vi.waitFor(async () => expect(await tabsToReload(f)).toBe(3));
  f.loadTab(1);
  expect(await tabsToReload(f)).toBe(2);
  f.navigateTab(2, `${OTHER}/next`);
  expect(await tabsToReload(f)).toBe(2);
  f.loadTab(2);
  expect(await tabsToReload(f)).toBe(1);
  f.closeTab(3);
  expect(await tabsToReload(f)).toBe(0);

  await f.setSite(true, false, OTHER);
  await vi.waitFor(async () => expect(await tabsToReload(f)).toBe(3));
  await f.setSite(false, false, OTHER);
  expect(await tabsToReload(f)).toBe(0);
  f.hostAccess.add(`${OTHER}/*`);
  f.api.scripting.executeScript.mockResolvedValue([]);
  await f.setSite(true, false, OTHER);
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
  await f.setSite(true, false, SITE);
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
  await f.setSite(true, false, OTHER);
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
  await f.setSite(true, false, OTHER);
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
  await f.setSite(true, false, OTHER);
  await vi.waitFor(() => expect(fail).toHaveLength(1));
  await f.setSite(false, false, OTHER);
  f.hostAccess.add(`${OTHER}/*`);
  f.api.scripting.executeScript.mockResolvedValue([]);
  await f.setSite(true, false, OTHER);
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
  await f.setSite(true, false, OTHER);
  await vi.waitFor(() => expect(fail).toHaveLength(1));
  await f.setSite(true, false, OTHER);
  await vi.waitFor(() => expect(fail).toHaveLength(2));
  fail[1]();
  await vi.waitFor(async () => expect(await tabsToReload(f)).toBe(1));
  fail[0]();
  await vi.waitFor(() => expect(f.reportFailure).toHaveBeenCalledTimes(2));
  expect(await tabsToReload(f)).toBe(1);
});

it("lists a site of the build in a private window when the widget did not reach its first tab", async () => {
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
    {
      origin: SITE,
      privateWindow: false,
      enabled: true,
      standard: true,
      unreachedTabs: 0,
    },
    {
      origin: SITE,
      privateWindow: true,
      enabled: true,
      standard: true,
      unreachedTabs: 1,
    },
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
  await f.setSite(true, false, SITE);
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
  await f.setSite(true, false, SITE);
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
  await f.setSite(true, false, SITE);
  await vi.waitFor(() => expect(f.reportFailure).toHaveBeenCalledOnce());
  expect(await tabsToReload(f, SITE)).toBe(1);
  expect(await f.setSite(true, true, SITE)).toEqual({ ok: true });
  await f.connect((await f.register()).nonce);
  expect(f.host.serve).toHaveBeenCalledOnce();
  expect(await tabsToReload(f, SITE)).toBe(0);
});

it("keeps the host permission while another enabled site on that host needs it", async () => {
  const f = fixture();
  await f.grantHost(`${OTHER}/*`);
  await f.setSite(true, false, OTHER);
  await f.setSite(true, true, OTHER);
  await f.setSite(true, false, `${OTHER}:8443`);
  await f.setSite(false, false, OTHER);
  await f.setSite(false, true, OTHER);
  expect(f.api.permissions.remove).not.toHaveBeenCalled();
  expect([...f.scripts.keys()]).toEqual([`moksha-site:${OTHER}:8443`]);
  await f.setSite(false, false, `${OTHER}:8443`);
  expect(f.api.permissions.remove).toHaveBeenCalledWith({
    origins: [`${OTHER}/*`],
  });
});

it("keeps a session grant when the background page reloads", async () => {
  const f = fixture();
  await f.grantHost(`${OTHER}/*`);
  await f.setSite(true, false, OTHER);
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
  const f = fixture();
  await f.grantHost(`${OTHER}/*`);
  await f.setSite(true, false, OTHER);
  await f.setSite(false, true);
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: `${SITE}/` },
    { id: 2, windowId: 7, url: `${OTHER}/offer` },
    { id: 3, windowId: 8, url: `${SITE}/`, incognito: true },
    { id: 4, windowId: 7, url: "https://elsewhere.test/" },
    { id: 5, windowId: 7, url: "about:blank" },
  ]);
  f.api.tabs.sendMessage.mockImplementation(async (id) => {
    if (id !== 1) throw new Error("Receiving end does not exist");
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
  await f.setSite(true, false, OTHER);
  f.removeHost(`${OTHER}/*`);
  await vi.waitFor(() => expect(f.session[OTHER_GRANT]).toBe(false));
  await vi.waitFor(() => expect(f.scripts.size).toBe(0));
  expect(f.host.closeSites).toHaveBeenCalledWith({
    origin: OTHER,
    privateWindow: false,
  });
  await expect(f.register(OTHER)).rejects.toThrow("not enabled");
});

it("creates no grant key when Firefox removes a permission no site used", async () => {
  const f = fixture();
  f.removeHost("https://other.test/*");
  await new Promise((resolve) => setTimeout(resolve));
  expect(f.session).toEqual({});
  expect(f.host.closeSites).not.toHaveBeenCalled();
});

it("groups the open tabs by origin for the picker, per window kind", async () => {
  const f = fixture();
  await f.grantHost(`${OTHER}/*`);
  await f.setSite(true, false, OTHER);
  await f.setSite(false, false, SITE);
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
  await f.setSite(false, false, "http://localhost:1423");
  expect(f.local).toEqual({
    [DISABLED_SITES_KEY]: ["normal:http://localhost:1423"],
  });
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
    {
      origin: SITE,
      privateWindow: false,
      enabled: true,
      standard: true,
      unreachedTabs: 0,
    },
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
  await expect(f.setSite(true, false, local)).rejects.toThrow(
    "has not given the extension access",
  );
  await f.grantHost("http://127.0.0.1/*");
  await f.setSite(true, false, local);
  expect(f.session).toEqual({ [`moksha-site:normal:${local}`]: true });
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
  await f.setSite(false, false, local);
  expect(f.host.closeSites).toHaveBeenCalledWith({
    origin: local,
    privateWindow: false,
  });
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
    {
      origin: SITE,
      privateWindow: false,
      enabled: true,
      standard: true,
      unreachedTabs: 0,
    },
  ]);
});

it("keeps the switch of a site per window kind, across restarts, and ends its open widgets", async () => {
  const f = fixture();
  await f.setSite(false);
  expect(f.local).toEqual({ [DISABLED_SITES_KEY]: [`normal:${SITE}`] });
  expect(f.host.closeSites).toHaveBeenCalledOnce();
  expect(f.host.closeSites).toHaveBeenCalledWith({
    origin: SITE,
    privateWindow: false,
  });
  await expect(f.register()).rejects.toThrow("disabled");

  const privateTab = { tab: { id: 2, incognito: true } };
  const { nonce } = await f.register(SITE, privateTab);
  await f.connect(nonce, privateTab);
  expect(f.host.serve).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ tabId: 2, privateWindow: true }),
  );
  const sites = (await f.send({ type: "moksha-list-sites" }, walletSender)) as {
    privateWindow: boolean;
    enabled: boolean;
  }[];
  expect(
    sites.map(({ privateWindow, enabled }) => [privateWindow, enabled]),
  ).toEqual([
    [false, false],
    [true, true],
  ]);

  await f.setSite(true);
  expect(f.local).toEqual({ [DISABLED_SITES_KEY]: [] });
  expect(f.host.closeSites).toHaveBeenCalledOnce();
  expect((await f.register()).nonce).toMatch(/^[0-9a-f]{32}$/);
});

it("keeps both switches when two are set at once", async () => {
  const f = fixture();
  await Promise.all([f.setSite(false, false), f.setSite(false, true)]);
  expect(f.local[DISABLED_SITES_KEY]).toEqual([
    `normal:${SITE}`,
    `private:${SITE}`,
  ]);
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

type OpenSiteCase = {
  sender: typeof walletSender | typeof promptSender;
  origin?: string;
  privateWindow?: boolean;
  windows?: { id: number; incognito: boolean }[];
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
    | { createWindow: object }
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
      session: { "moksha-site:normal:https://added.test": true },
      tabs: [
        { id: 1, windowId: 8, url: "https://added.test/", incognito: true },
        { id: 2, windowId: 7, url: "https://added.test/" },
      ],
      opens: { focus: [2, 7] },
    },
  ],
  [
    "does not open a site whose grant the person took back",
    {
      sender: walletSender,
      origin: "https://added.test",
      session: { "moksha-site:normal:https://added.test": false },
      tabs: [],
      opens: { error: "Enable this website" },
    },
  ],
  [
    "opens only the enabled copy across normal and private windows",
    {
      sender: walletSender,
      disabled: ["normal:https://swap.test"],
      tabs: [
        { id: 1, windowId: 7, url: "https://swap.test/", incognito: false },
        { id: 2, windowId: 8, url: "https://swap.test/", incognito: true },
      ],
      opens: { focus: [2, 8] },
    },
  ],
  [
    "does not open a disabled copy",
    {
      sender: walletSender,
      disabled: ["normal:https://swap.test"],
      tabs: [],
      opens: { error: "Enable this website" },
    },
  ],
  [
    "focuses only a tab of the asked window kind",
    {
      sender: walletSender,
      privateWindow: true,
      tabs: [
        { id: 1, windowId: 7, url: "https://swap.test/" },
        { id: 2, windowId: 8, url: "https://swap.test/", incognito: true },
      ],
      opens: { focus: [2, 8] },
    },
  ],
  [
    "focuses only a normal tab when the wallet asks for one",
    {
      sender: walletSender,
      privateWindow: false,
      tabs: [
        { id: 2, windowId: 8, url: "https://swap.test/", incognito: true },
        { id: 1, windowId: 7, url: "https://swap.test/" },
      ],
      opens: { focus: [1, 7] },
    },
  ],
  [
    "opens a private-window site in an open private window, never in the wallet's",
    {
      sender: walletSender,
      privateWindow: true,
      session: { "moksha-site:private:https://added.test": true },
      origin: "https://added.test",
      tabs: [{ id: 1, windowId: 7, url: "https://added.test/" }],
      windows: [
        { id: 7, incognito: false },
        { id: 8, incognito: true },
      ],
      opens: {
        create: { url: "https://added.test", windowId: 8, active: true },
        focusWindow: 8,
      },
    },
  ],
  [
    "opens a private window for a private-window site when none is open",
    {
      sender: walletSender,
      privateWindow: true,
      session: { "moksha-site:private:https://added.test": true },
      origin: "https://added.test",
      tabs: [],
      windows: [{ id: 7, incognito: false }],
      opens: {
        createWindow: { url: "https://added.test", incognito: true },
      },
    },
  ],
  [
    "does not open a private-window copy that is not enabled",
    {
      sender: walletSender,
      privateWindow: true,
      origin: "https://added.test",
      session: { "moksha-site:normal:https://added.test": true },
      tabs: [{ id: 1, windowId: 7, url: "https://added.test/" }],
      opens: { error: "Enable this website" },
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
      privateWindow,
      windows = [],
      tabs,
      opens,
    },
  ) => {
    const f = fixture(standard, development);
    f.local[DISABLED_SITES_KEY] = disabled;
    Object.assign(f.session, session);
    f.api.tabs.query.mockResolvedValue(tabs);
    f.api.windows.getAll.mockResolvedValue(windows);
    const open = f.send(
      { type: "moksha-open-site", origin, privateWindow },
      sender,
    );

    if ("error" in opens) {
      await expect(open).rejects.toThrow(opens.error);
      expect(f.api.tabs.create).not.toHaveBeenCalled();
      expect(f.api.windows.create).not.toHaveBeenCalled();
      return;
    }
    expect(await open).toEqual({ ok: true });
    if ("createWindow" in opens) {
      expect(f.api.windows.create).toHaveBeenCalledWith(opens.createWindow);
      expect(f.api.tabs.create).not.toHaveBeenCalled();
      return;
    }
    expect(f.api.windows.create).not.toHaveBeenCalled();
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
      {
        type: "moksha-set-site",
        origin: "https://swap.test",
        privateWindow: false,
        enabled: false,
      },
      sender,
    ),
  ).toBeUndefined();
  expect(f.session).toEqual({});
  expect(f.local).toEqual({});
  expect(f.host.closeSites).not.toHaveBeenCalled();
});
