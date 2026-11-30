import { expect, it, vi } from "vitest";
import { installSiteAccess, siteOrigin } from "./site-access";
import { hostPattern } from "./site-policy";

type Tab = {
  id: number;
  windowId: number;
  url?: string;
  title?: string;
  incognito?: boolean;
};

function fixture(standardOrigins: string[] = [], hosts: string[] = []) {
  const session: Record<string, unknown> = {};
  const hostAccess = new Set(hosts);
  const scripts = new Map<string, Record<string, unknown>>();
  const required = standardOrigins.map(hostPattern);
  let receive!: (
    message: Record<string, unknown>,
    sender: Record<string, unknown>,
  ) => unknown;
  const hostsRemoved = new Set<() => void>();
  const api = {
    runtime: {
      id: "moksha",
      getURL: (path: string) => `moz-extension://wallet/${path}`,
      getManifest: () => ({
        permissions: ["storage", "scripting", "tabs", ...required],
      }),
      onMessage: {
        addListener: (fn: typeof receive) => {
          receive = fn;
        },
      },
    },
    storage: {
      session: {
        get: async (key: string | string[] | null) =>
          key === null
            ? { ...session }
            : Object.fromEntries(
                (Array.isArray(key) ? key : [key]).map((k) => [k, session[k]]),
              ),
        set: async (values: object) => {
          Object.assign(session, values);
        },
        remove: async (keys: string[]) => {
          keys.forEach((key) => delete session[key]);
        },
      },
    },
    tabs: {
      query: vi.fn(async (_query: object): Promise<Tab[]> => [
        { id: 3, windowId: 7 },
      ]),
      update: vi.fn(async (_id: number, _options: object) => ({})),
      create: vi.fn(async ({ windowId = 30 }: { windowId?: number }) => ({
        id: 20,
        windowId,
      })),
      sendMessage: vi.fn(async (_id: number, _message: object) => ({
        ready: true,
      })),
    },
    windows: {
      update: vi.fn(async (_id: number, _options: object) => ({})),
      create: vi.fn(async (_options: { url: string }) => ({ id: 7 })),
      remove: vi.fn(async (_id: number) => {}),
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
  const openWallet = vi.fn(async () => ({ id: 3 }));
  const websites = {
    attach: vi.fn(async (_message: object) => ({ ready: true })),
    closeSites: vi.fn((_filter?: object) => {}),
  };
  const restart = () => {
    hostsRemoved.clear();
    installSiteAccess(
      {
        standardOrigins,
        network: "testnet",
        openWallet,
        websites: Promise.resolve(websites),
      },
      api as unknown as ExtensionBrowser,
    );
  };
  restart();
  const send = async (
    message: Record<string, unknown>,
    sender: Record<string, unknown>,
  ) => receive(message, sender);
  const connect = (url: string, extra = {}, message = {}) =>
    send(
      {
        type: "moksha-site-connect",
        network: "testnet",
        session: "document-session",
        ...message,
      },
      { id: "moksha", frameId: 0, url, tab: { id: 1 }, ...extra },
    );
  return {
    api,
    session,
    openWallet,
    websites,
    connect,
    send,
    restart,
    scripts,
    hostAccess,
    grantHost: async (pattern: string) => {
      await vi.waitFor(() => expect(api.permissions.getAll).toHaveBeenCalled());
      hostAccess.add(pattern);
    },
    setSite: (origin: string, enabled: boolean, privateWindow = false) =>
      send(
        { type: "moksha-set-site", origin, privateWindow, enabled },
        walletSender,
      ),
    removeHost: (pattern: string) => {
      hostAccess.delete(pattern);
      for (const fn of hostsRemoved) fn();
    },
  };
}

const walletSender = {
  id: "moksha",
  url: "moz-extension://wallet/index.html",
  frameId: 0,
  tab: { id: 3, windowId: 7 },
};

const grants = (session: Record<string, unknown>) =>
  Object.keys(session).filter((key) => key.startsWith("moksha-site:"));

it.each([
  "https://demo-mainnet.eigenwallet.org",
  "https://atomic.orangefren.com",
])("enables %s before any settings change or wallet tab", async (origin) => {
  const f = fixture([origin]);
  expect(await f.send({ type: "moksha-list-sites" }, walletSender)).toEqual([
    {
      origin,
      privateWindow: false,
      enabled: true,
      standard: true,
    },
  ]);
  expect(await f.connect(origin + "/swaps")).toEqual({ ready: true });
  expect(f.websites.attach).toHaveBeenCalledWith({
    origin,
    network: "testnet",
    session: "document-session",
    tabId: 1,
    privateWindow: false,
  });
  expect(f.api.windows.create).not.toHaveBeenCalled();
  expect(f.openWallet).not.toHaveBeenCalled();
  expect(f.scripts.size).toBe(0);
});

it("enables standard sites privately and keeps explicit disables per window kind", async () => {
  const origin = "https://demo-mainnet.eigenwallet.org";
  const f = fixture([origin]);
  await f.connect(origin);
  await f.setSite(origin, false);
  expect(f.websites.closeSites).toHaveBeenCalledWith({
    origin,
    privateWindow: false,
  });
  const privateTab = { tab: { id: 2, incognito: true } };
  expect(await f.connect(origin, privateTab)).toEqual({ ready: true });
  expect(f.websites.attach).toHaveBeenLastCalledWith(
    expect.objectContaining({ tabId: 2, privateWindow: true }),
  );
  expect(await f.send({ type: "moksha-list-sites" }, walletSender)).toEqual([
    expect.objectContaining({ privateWindow: false, enabled: false }),
    expect.objectContaining({ privateWindow: true, enabled: true }),
  ]);
  expect(await f.connect(origin)).toEqual({ state: "permission_required" });
  expect(f.api.windows.create).not.toHaveBeenCalled();
  await f.setSite(origin, true);
  expect(f.api.permissions.contains).not.toHaveBeenCalled();
  expect(await f.connect(origin)).toEqual({ ready: true });
});

it("disconnects standard sites in both window kinds even before their first visit", async () => {
  const origin = "https://demo-mainnet.eigenwallet.org";
  const f = fixture([origin]);
  await f.send({ type: "moksha-disconnect-sites" }, walletSender);
  f.restart();
  for (const incognito of [false, true]) {
    for (const message of [{}, { probe: true }])
      expect(
        await f.connect(origin, { tab: { id: 1, incognito } }, message),
      ).toEqual({ state: "permission_required" });
  }
  expect(f.websites.closeSites).toHaveBeenCalledWith({});
  expect(f.websites.attach).not.toHaveBeenCalled();
  expect(f.api.windows.create).not.toHaveBeenCalled();
});

it("ignores an origin claimed by the page and connects only what the wallet enabled", async () => {
  const f = fixture(["https://demo-mainnet.eigenwallet.org"]);
  await f.grantHost("http://localhost/*");
  expect(
    await f.connect(
      "http://localhost:8894/swaps",
      {},
      { origin: "https://demo-mainnet.eigenwallet.org" },
    ),
  ).toEqual({ state: "permission_required" });
  expect(f.websites.attach).not.toHaveBeenCalled();
  await f.setSite("http://localhost:8894", true);
  await f.connect("http://localhost:8894/swaps");
  expect(f.websites.attach).toHaveBeenCalledWith(
    expect.objectContaining({ origin: "http://localhost:8894" }),
  );
});

it("grants nothing, opens nothing and asks nothing for a site the wallet never enabled", async () => {
  const f = fixture(["https://demo-mainnet.eigenwallet.org"]);
  const website = {
    id: "moksha",
    frameId: 0,
    url: "https://evil.example/swaps",
    tab: { id: 1 },
  };
  for (const message of [{}, { probe: true }])
    expect(await f.connect(website.url, {}, message)).toEqual({
      state: "permission_required",
    });
  await expect(
    f.send({ type: "moksha-open-wallet" }, website),
  ).rejects.toThrow("Enable this website");
  expect(
    await f.send(
      {
        type: "moksha-set-site",
        origin: "https://evil.example",
        privateWindow: false,
        enabled: true,
      },
      website,
    ),
  ).toBeUndefined();
  await expect(f.setSite("https://evil.example", true)).rejects.toThrow(
    "has not given the extension access",
  );
  expect(grants(f.session)).toEqual([]);
  expect(f.session).toEqual({});
  expect(f.scripts.size).toBe(0);
  expect(f.api.windows.create).not.toHaveBeenCalled();
  expect(f.api.tabs.sendMessage).not.toHaveBeenCalled();
  expect(f.websites.attach).not.toHaveBeenCalled();
  expect(f.openWallet).not.toHaveBeenCalled();
  expect(
    (
      (await f.send({ type: "moksha-list-sites" }, walletSender)) as {
        origin: string;
      }[]
    ).some((site) => site.origin === "https://evil.example"),
  ).toBe(false);
});

it("registers a content script for an enabled site and gives its host back when it is off", async () => {
  const f = fixture();
  await f.grantHost("https://swap.test/*");
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: "https://swap.test/offer" },
    { id: 2, windowId: 8, url: "https://swap.test/offer", incognito: true },
    { id: 3, windowId: 7, url: "https://other.test/" },
  ]);
  await f.setSite("https://swap.test", true);
  expect([...f.scripts.values()]).toEqual([
    {
      id: "moksha-site:https://swap.test",
      matches: ["https://swap.test/*"],
      js: ["content.js"],
      runAt: "document_start",
      allFrames: false,
      persistAcrossSessions: false,
    },
  ]);
  expect(f.api.scripting.executeScript).toHaveBeenCalledOnce();
  expect(f.api.scripting.executeScript).toHaveBeenCalledWith({
    target: { tabId: 1, frameIds: [0] },
    files: ["content.js"],
  });
  expect(await f.connect("https://swap.test/offer")).toEqual({ ready: true });
  await f.setSite("https://swap.test", false);
  expect(f.scripts.size).toBe(0);
  expect(f.api.permissions.remove).toHaveBeenCalledWith({
    origins: ["https://swap.test/*"],
  });
  expect(f.websites.closeSites).toHaveBeenCalledWith({
    origin: "https://swap.test",
    privateWindow: false,
  });
  expect(await f.connect("https://swap.test/offer")).toEqual({
    state: "permission_required",
  });
});

it("keeps the host permission while another enabled site on that host needs it", async () => {
  const f = fixture();
  await f.grantHost("http://localhost/*");
  await f.setSite("http://localhost:8888", true);
  await f.setSite("http://localhost:8889", true);
  await f.setSite("http://localhost:8888", false);
  expect(f.api.permissions.remove).not.toHaveBeenCalled();
  expect([...f.scripts.keys()]).toEqual(["moksha-site:http://localhost:8889"]);
  await f.setSite("http://localhost:8889", false);
  expect(f.api.permissions.remove).toHaveBeenCalledWith({
    origins: ["http://localhost/*"],
  });
});

it("retains session grants across background suspension without keeping a broker port alive", async () => {
  const f = fixture();
  await f.grantHost("http://localhost/*");
  await f.setSite("http://localhost:8888", true);
  f.restart();
  await vi.waitFor(() =>
    expect(f.api.scripting.getRegisteredContentScripts).toHaveBeenCalledTimes(
      3,
    ),
  );
  expect([...f.scripts.keys()]).toEqual(["moksha-site:http://localhost:8888"]);
  expect(await f.connect("http://localhost:8888/another-page")).toEqual({
    ready: true,
  });
});

it("gives back the host permission of a site that no grant needs at startup", async () => {
  const f = fixture([], ["https://swap.test/*"]);
  await vi.waitFor(() =>
    expect(f.api.permissions.remove).toHaveBeenCalledWith({
      origins: ["https://swap.test/*"],
    }),
  );
  expect(f.hostAccess.size).toBe(0);
  expect(f.scripts.size).toBe(0);
});

it("drops the grant of a site whose host permission Firefox took back", async () => {
  const f = fixture();
  await f.grantHost("https://swap.test/*");
  await f.setSite("https://swap.test", true);
  f.removeHost("https://swap.test/*");
  await vi.waitFor(() =>
    expect(f.session["moksha-site:normal:https://swap.test"]).toBe(false),
  );
  expect(f.scripts.size).toBe(0);
  expect(f.websites.closeSites).toHaveBeenCalledWith({
    origin: "https://swap.test",
    privateWindow: false,
  });
  expect(await f.connect("https://swap.test/offer")).toEqual({
    state: "permission_required",
  });
});

it("creates no grant key when Firefox removes a permission no site used", async () => {
  const f = fixture(["https://demo-mainnet.eigenwallet.org"]);
  f.removeHost("https://other.test/*");
  await new Promise((resolve) => setTimeout(resolve));
  expect(f.session).toEqual({});
});

it("keeps private-window grants separate and revokes them from the wallet tab", async () => {
  const f = fixture();
  await f.grantHost("http://localhost/*");
  await f.setSite("http://localhost:8888", true);
  await f.setSite("http://localhost:8888", true, true);
  expect(await f.connect("http://localhost:8888")).toEqual({ ready: true });
  expect(
    await f.connect("http://localhost:8888", {
      tab: { id: 2, incognito: true },
    }),
  ).toEqual({ ready: true });
  await f.send({ type: "moksha-disconnect-sites" }, walletSender);
  expect(grants(f.session).map((key) => f.session[key])).toEqual([
    false,
    false,
  ]);
  expect(f.scripts.size).toBe(0);
  expect(f.api.permissions.remove).toHaveBeenCalledWith({
    origins: ["http://localhost/*"],
  });
  expect(f.websites.closeSites).toHaveBeenCalledWith({});
});

it("rejects subframes and senders outside the extension", () => {
  const sender = {
    id: "moksha",
    url: "https://demo-mainnet.eigenwallet.org",
    frameId: 0,
    tab: { id: 1, windowId: 1, incognito: false },
  };
  expect(() => siteOrigin({ ...sender, frameId: 2 }, "moksha")).toThrow();
  expect(() => siteOrigin({ ...sender, id: "other" }, "moksha")).toThrow();
  expect(() =>
    siteOrigin({ ...sender, url: "moz-extension://wallet/index.html" }, "moksha"),
  ).toThrow("Unsupported website origin");
});

it("lists a site only after the wallet enabled it, and only from the wallet tab", async () => {
  const f = fixture();
  await f.grantHost("http://localhost/*");
  expect(await f.connect("http://localhost:8888/swaps")).toEqual({
    state: "permission_required",
  });
  expect(await f.send({ type: "moksha-list-sites" }, walletSender)).toEqual([]);
  await f.setSite("http://localhost:8888", true);
  expect(await f.send({ type: "moksha-list-sites" }, walletSender)).toEqual([
    {
      origin: "http://localhost:8888",
      privateWindow: false,
      enabled: true,
      standard: false,
    },
  ]);
  await f.connect("http://localhost:8888/swaps");
  expect(f.websites.attach).toHaveBeenCalledOnce();
});

it("lets a disabled standard site open management without granting access to the wallet", async () => {
  const origin = "https://demo-mainnet.eigenwallet.org";
  const f = fixture([origin]);
  await f.setSite(origin, false);
  const sender = {
    id: "moksha",
    frameId: 0,
    url: `${origin}/swap`,
    tab: { id: 1 },
  };
  await f.send({ type: "moksha-open-wallet" }, sender);
  expect(f.openWallet).toHaveBeenCalledOnce();
  expect(f.openWallet).toHaveBeenCalledWith({ granted: false });
  expect(await f.connect(sender.url, {}, { probe: true })).toEqual({
    state: "permission_required",
  });
  expect(f.api.tabs.sendMessage).not.toHaveBeenCalled();
});

it("revokes live connections when the Settings disable a site", async () => {
  const f = fixture();
  await f.grantHost("http://localhost/*");
  await f.setSite("http://localhost:8888", true);
  await f.connect("http://localhost:8888");
  await expect(f.setSite("http://localhost:8888", false)).resolves.toEqual({
    ok: true,
  });
  expect(f.websites.closeSites).toHaveBeenCalledWith({
    origin: "http://localhost:8888",
    privateWindow: false,
  });
});

it("probes permission and connects a granted site without opening anything", async () => {
  const f = fixture(["https://demo-mainnet.eigenwallet.org"]);
  const probe = (url: string) => f.connect(url, {}, { probe: true });
  expect(await probe("http://localhost:8888")).toEqual({
    state: "permission_required",
  });
  expect(await probe("https://demo-mainnet.eigenwallet.org")).toEqual({
    ready: true,
  });
  expect(f.api.windows.create).not.toHaveBeenCalled();
  expect(f.websites.attach).toHaveBeenCalledWith(
    expect.objectContaining({ origin: "https://demo-mainnet.eigenwallet.org" }),
  );
  expect(f.openWallet).not.toHaveBeenCalled();
});

it("reports the same state to both window kinds for a site without access", async () => {
  const f = fixture();
  const probe = (incognito: boolean) =>
    f.connect(
      "http://localhost:8888",
      { tab: { id: 2, incognito } },
      { probe: true },
    );
  expect(await probe(false)).toEqual({ state: "permission_required" });
  expect(await probe(true)).toEqual({ state: "permission_required" });
});

it("orders revocation after attach dispatch without waiting for the attach reply", async () => {
  const f = fixture(["https://demo-mainnet.eigenwallet.org"]);
  const get = f.api.storage.session.get;
  let reads = 0;
  let release!: () => void;
  vi.spyOn(f.api.storage.session, "get").mockImplementation(async (key) => {
    const value = await get(key);
    if (key === null && ++reads === 2)
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    return value;
  });
  const order: string[] = [];
  let finishAttach!: () => void;
  f.websites.attach.mockImplementation(async () => {
    order.push("attach");
    await new Promise<void>((resolve) => {
      finishAttach = resolve;
    });
    return { ready: true };
  });
  f.websites.closeSites.mockImplementation(() => {
    order.push("close");
  });
  const connection = f.connect(
    "https://demo-mainnet.eigenwallet.org",
    {},
    { probe: true },
  );
  await vi.waitFor(() => expect(release).toBeDefined());
  const revoke = f.setSite("https://demo-mainnet.eigenwallet.org", false);
  release();
  await revoke;
  expect(order).toEqual(["attach", "close"]);
  finishAttach();
  await connection;
});

it("groups the open tabs by origin for the picker, per window kind", async () => {
  const f = fixture(["https://demo-mainnet.eigenwallet.org"]);
  await f.grantHost("https://swap.test/*");
  await f.setSite("https://swap.test", true);
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: "https://swap.test/offer?a=1#b", title: "Swap" },
    { id: 2, windowId: 7, url: "https://swap.test/history", title: "History" },
    { id: 3, windowId: 7, url: "https://demo-mainnet.eigenwallet.org/" },
    { id: 4, windowId: 7, url: "http://plain.test:8080/", title: "Plain" },
    { id: 5, windowId: 7, url: "about:newtab", title: "New tab" },
    { id: 6, windowId: 7, url: "moz-extension://wallet/index.html" },
    { id: 7, windowId: 7, url: "file:///tmp/page.html" },
    { id: 8, windowId: 7 },
    { id: 10, windowId: 7, url: "" },
    { id: 9, windowId: 8, url: "https://private.test/", incognito: true },
  ]);
  expect(
    await f.send({ type: "moksha-list-open-tabs" }, walletSender),
  ).toEqual([
    {
      origin: "http://plain.test:8080",
      title: "Plain",
      tabs: 1,
      enabled: false,
      standard: false,
    },
    {
      origin: "https://demo-mainnet.eigenwallet.org",
      title: "",
      tabs: 1,
      enabled: true,
      standard: true,
    },
    {
      origin: "https://swap.test",
      title: "Swap",
      tabs: 2,
      enabled: true,
      standard: false,
    },
  ]);
  expect(
    await f.send({ type: "moksha-list-open-tabs" }, {
      ...walletSender,
      tab: { id: 3, windowId: 8, incognito: true },
    }),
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

const promptSender = {
  id: "moksha",
  url: "moz-extension://wallet/index.html?prompt",
  frameId: 0,
  tab: { id: 5, windowId: 9, incognito: false },
};

type OpenSiteCase = {
  sender: typeof walletSender | typeof promptSender;
  origin?: string;
  standard?: string[];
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
    "refuses an origin that is not in the site list",
    {
      sender: walletSender,
      origin: "https://evil.test",
      tabs: [],
      opens: { error: "not in the extension's site list" },
    },
  ],
  [
    "opens only the enabled copy across normal and private windows",
    {
      sender: walletSender,
      session: { "moksha-site:normal:https://swap.test": false },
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
      session: { "moksha-site:normal:https://swap.test": false },
      tabs: [],
      opens: { error: "Enable this website" },
    },
  ],
  [
    "focuses a localhost tab of the same port",
    {
      sender: walletSender,
      origin: "http://localhost:5173",
      standard: [],
      session: { "moksha-site:normal:http://localhost:5173": true },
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
      session = {},
      tabs,
      opens,
    },
  ) => {
    const f = fixture(standard);
    Object.assign(f.session, session);
    f.api.tabs.query.mockResolvedValue(tabs);
    const open = f.send({ type: "moksha-open-site", origin }, sender);

    if ("error" in opens) {
      await expect(open).rejects.toThrow(opens.error);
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
  [
    "another extension page",
    { ...walletSender, url: "moz-extension://wallet/other.html" },
  ],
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
    await f.send({ type: "moksha-list-open-tabs" }, sender),
  ).toBeUndefined();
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
  expect(
    await f.send({ type: "moksha-disconnect-sites" }, sender),
  ).toBeUndefined();
  expect(f.session).toEqual({});
  expect(f.websites.closeSites).not.toHaveBeenCalled();
});
