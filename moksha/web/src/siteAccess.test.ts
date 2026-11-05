import { expect, it, vi } from "vitest";
import { installSiteAccess, siteOrigin } from "../firefox/site-access";

function fixture(standardOrigins: string[] = [], development = true) {
  const session: Record<string, unknown> = {};
  let receive!: (
    message: Record<string, unknown>,
    sender: Record<string, unknown>,
  ) => unknown;
  const removed = new Set<(id: number) => void>();
  const api = {
    runtime: {
      id: "moksha",
      getURL: (path: string) => `moz-extension://wallet/${path}`,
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
      query: vi.fn(
        async (
          _query: object,
        ): Promise<
          { id: number; windowId: number; url?: string; incognito?: boolean }[]
        > => [{ id: 3, windowId: 7 }],
      ),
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
      onRemoved: {
        addListener: (fn: (id: number) => void) => removed.add(fn),
        removeListener: (fn: (id: number) => void) => removed.delete(fn),
      },
    },
  };
  const openWallet = vi.fn(async () => ({ id: 3 }));
  const websites = {
    attach: vi.fn(async (_message: object) => ({ ready: true })),
    closeSites: vi.fn((_filter?: object) => {}),
  };
  const restart = () => {
    removed.clear();
    installSiteAccess(
      {
        standardOrigins,
        network: "testnet",
        openWallet,
        development,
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
  const prompt = () => {
    const url = api.windows.create.mock.calls.at(-1)![0].url;
    return {
      id: new URL(url).searchParams.get("request"),
      sender: { id: "moksha", url },
    };
  };
  const decide = (action: string) => {
    const { id, sender } = prompt();
    return send({ type: "moksha-site-decision", id, action }, sender);
  };
  return {
    api,
    session,
    openWallet,
    websites,
    connect,
    prompt,
    decide,
    send,
    restart,
    closePrompt: () => {
      for (const fn of removed) fn(7);
    },
    closeWindow: (windowId: number) => {
      for (const fn of removed) fn(windowId);
    },
  };
}

it.each([
  "https://demo-mainnet.eigenwallet.org",
  "https://atomic.orangefren.com",
])("enables %s before any settings change or wallet tab", async (origin) => {
  const f = fixture([origin], false);
  expect(await f.send({ type: "moksha-list-sites" }, walletSender)).toEqual([
    {
      origin,
      url: origin,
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
});

it("enables standard sites privately and keeps explicit disables per window kind", async () => {
  const f = fixture(["https://demo-mainnet.eigenwallet.org"]);
  await f.connect("https://demo-mainnet.eigenwallet.org");
  await f.send(
    {
      type: "moksha-set-site",
      origin: "https://demo-mainnet.eigenwallet.org",
      privateWindow: false,
      enabled: false,
    },
    walletSender,
  );
  const privateTab = { tab: { id: 2, incognito: true } };
  expect(
    await f.connect("https://demo-mainnet.eigenwallet.org", privateTab),
  ).toEqual({ ready: true });
  expect(f.websites.attach).toHaveBeenLastCalledWith(
    expect.objectContaining({ tabId: 2, privateWindow: true }),
  );
  await expect(
    f.connect("https://demo-mainnet.eigenwallet.org"),
  ).rejects.toThrow("disabled");
  expect(f.api.windows.create).not.toHaveBeenCalled();
});

it("disconnects standard sites in both window kinds even before their first visit", async () => {
  const origin = "https://demo-mainnet.eigenwallet.org";
  const f = fixture([origin]);
  await f.send({ type: "moksha-disconnect-sites" }, walletSender);
  f.restart();
  for (const incognito of [false, true]) {
    await expect(
      f.connect(origin, { tab: { id: 1, incognito } }),
    ).rejects.toThrow("disabled");
    expect(
      await f.connect(origin, { tab: { id: 1, incognito } }, { probe: true }),
    ).toEqual({ state: "permission_required" });
  }
  expect(f.websites.closeSites).toHaveBeenCalledWith({});
  expect(f.websites.attach).not.toHaveBeenCalled();
  expect(f.api.windows.create).not.toHaveBeenCalled();
});

it("requires an extension-owned decision and ignores an origin claimed by the page", async () => {
  const f = fixture(["https://demo-mainnet.eigenwallet.org"]);
  const connection = f.connect(
    "http://localhost:8894/swaps",
    {},
    { origin: "https://demo-mainnet.eigenwallet.org" },
  );
  await vi.waitFor(() => expect(f.api.windows.create).toHaveBeenCalledOnce());
  expect(f.openWallet).not.toHaveBeenCalled();
  const { id } = f.prompt();
  await expect(
    f.send(
      { type: "moksha-site-decision", id, action: "allow" },
      { id: "moksha", url: "http://localhost:8894" },
    ),
  ).rejects.toThrow("extension prompt");
  await f.decide("allow");
  await connection;
  await f.connect("http://localhost:8894/swaps");
  expect(f.websites.attach).toHaveBeenCalledWith(
    expect.objectContaining({ origin: "http://localhost:8894" }),
  );
});

it.each(["deny", "close"])(
  "does not open the wallet after %s",
  async (action) => {
    const f = fixture();
    expect(await f.connect("http://localhost:8888")).toEqual({
      pending: true,
      state: "permission_pending",
    });
    await vi.waitFor(() => expect(f.api.windows.create).toHaveBeenCalledOnce());
    if (action === "deny") await f.decide("deny");
    else f.closePrompt();
    await vi.waitFor(() =>
      expect(f.api.tabs.sendMessage).toHaveBeenCalledWith(
        1,
        {
          type: "moksha-site-access-result",
          session: "document-session",
          allowed: false,
        },
        { frameId: 0 },
      ),
    );
    expect(f.websites.attach).not.toHaveBeenCalled();
    expect(
      Object.keys(f.session).filter((key) => key.startsWith("moksha-site:")),
    ).toEqual([]);
  },
);

it("retains session grants across background suspension without keeping a broker port alive", async () => {
  const f = fixture();
  const connection = f.connect("http://localhost:8888");
  await vi.waitFor(() => expect(f.api.windows.create).toHaveBeenCalled());
  await f.decide("allow");
  await connection;
  f.restart();
  await f.connect("http://localhost:8888/another-page");
  expect(f.api.windows.create).toHaveBeenCalledOnce();
});

it("keeps private-window grants separate and revokes them from the wallet tab", async () => {
  const f = fixture();
  const normal = f.connect("http://localhost:8888");
  await vi.waitFor(() => expect(f.api.windows.create).toHaveBeenCalledTimes(1));
  await f.decide("allow");
  await normal;
  const privateConnection = f.connect("http://localhost:8888", {
    tab: { id: 2, incognito: true },
  });
  await vi.waitFor(() => expect(f.api.windows.create).toHaveBeenCalledTimes(2));
  await f.decide("allow");
  await privateConnection;
  await f.send(
    { type: "moksha-disconnect-sites" },
    {
      id: "moksha",
      url: "moz-extension://wallet/index.html#wallet",
      frameId: 0,
      tab: { id: 3 },
    },
  );
  expect(
    Object.keys(f.session).filter((key) => key.startsWith("moksha-site:")),
  ).toEqual([]);
  expect(f.websites.closeSites).toHaveBeenCalledWith({});
});

it("rejects subframes and senders outside the extension", () => {
  const sender = {
    id: "moksha",
    url: "https://demo-mainnet.eigenwallet.org",
    frameId: 0,
    tab: { id: 1, windowId: 1, incognito: false },
  };
  expect(() =>
    siteOrigin({ ...sender, frameId: 2 }, "moksha", [], false),
  ).toThrow();
  expect(() =>
    siteOrigin({ ...sender, id: "other" }, "moksha", [], false),
  ).toThrow();
});

const walletSender = {
  id: "moksha",
  url: "moz-extension://wallet/index.html",
  frameId: 0,
  tab: { id: 3, windowId: 7 },
};
it.each([
  "https://evil.example",
  "http://localhost:8888",
  "https://demo-mainnet.eigenwallet.org:8443",
])(
  "rejects %s in release builds even with a stored grant or a spoofed origin",
  async (origin) => {
    const f = fixture(
      ["https://demo-mainnet.eigenwallet.org", "https://atomic.orangefren.com"],
      false,
    );
    f.session[`moksha-site:normal:${origin}`] = true;
    f.session[`moksha-site-seen:normal:${origin}`] = {
      origin,
      url: origin,
      privateWindow: false,
    };
    await expect(
      f.connect(origin, {}, { origin: "https://atomic.orangefren.com" }),
    ).rejects.toThrow("does not allow");
    await expect(f.connect(origin, {}, { probe: true })).rejects.toThrow(
      "does not allow",
    );
    await expect(
      f.send(
        { type: "moksha-open-wallet" },
        { id: "moksha", frameId: 0, url: origin, tab: { id: 1 } },
      ),
    ).rejects.toThrow("does not allow");
    await expect(
      f.send(
        {
          type: "moksha-set-site",
          origin,
          enabled: true,
          privateWindow: false,
        },
        walletSender,
      ),
    ).rejects.toThrow("does not allow");
    const sites = (await f.send(
      { type: "moksha-list-sites" },
      walletSender,
    )) as { origin: string }[];
    expect(sites.some((site) => site.origin === origin)).toBe(false);
    expect(f.openWallet).not.toHaveBeenCalled();
    expect(f.websites.attach).not.toHaveBeenCalled();
    expect(f.api.windows.create).not.toHaveBeenCalled();
    expect(f.api.tabs.sendMessage).not.toHaveBeenCalled();
  },
);
it("lists denied attempts and lets only the extension enable them", async () => {
  const f = fixture();
  const attempt = f.connect("http://localhost:8888/swaps");
  await attempt;
  await vi.waitFor(() => expect(f.api.windows.create).toHaveBeenCalled());
  await f.decide("deny");
  expect(await f.send({ type: "moksha-list-sites" }, walletSender)).toEqual([
    {
      origin: "http://localhost:8888",
      url: "http://localhost:8888/swaps",
      privateWindow: false,
      enabled: false,
      standard: false,
    },
  ]);
  const toggle = {
    type: "moksha-set-site",
    origin: "http://localhost:8888",
    privateWindow: false,
    enabled: true,
  };
  await f.send(toggle, {
    id: "moksha",
    url: "http://localhost:8888",
    tab: { id: 1 },
  });
  expect(f.session["moksha-site:normal:http://localhost:8888"]).not.toBe(true);
  await f.send(toggle, walletSender);
  await f.connect("http://localhost:8888/swaps");
  expect(f.api.windows.create).toHaveBeenCalledTimes(1);
});

it("closes the prompt when the Settings decide its request", async () => {
  const f = fixture();
  await f.connect("http://localhost:8888/swaps");
  await vi.waitFor(() => expect(f.api.windows.create).toHaveBeenCalled());
  await f.send(
    {
      type: "moksha-set-site",
      origin: "http://localhost:8888",
      privateWindow: false,
      enabled: true,
    },
    walletSender,
  );
  expect(f.api.windows.remove).toHaveBeenCalledWith(7);
});

it("can disable even a standard site and closes only its connections", async () => {
  const f = fixture(["https://demo-mainnet.eigenwallet.org"]);
  await f.connect("https://demo-mainnet.eigenwallet.org");
  await f.send(
    {
      type: "moksha-set-site",
      origin: "https://demo-mainnet.eigenwallet.org",
      privateWindow: false,
      enabled: false,
    },
    walletSender,
  );
  expect(f.websites.closeSites).toHaveBeenCalledWith({
    origin: "https://demo-mainnet.eigenwallet.org",
    privateWindow: false,
  });
  await expect(
    f.connect("https://demo-mainnet.eigenwallet.org"),
  ).rejects.toThrow("disabled");
  expect(f.api.windows.create).not.toHaveBeenCalled();
  await f.send(
    {
      type: "moksha-set-site",
      origin: "https://demo-mainnet.eigenwallet.org",
      privateWindow: false,
      enabled: true,
    },
    walletSender,
  );
  await f.connect("https://demo-mainnet.eigenwallet.org");
});

it("resumes a pending approval after the event page was suspended", async () => {
  const f = fixture();
  expect(await f.connect("http://localhost:8888")).toEqual({
    pending: true,
    state: "permission_pending",
  });
  const { id } = f.prompt();
  f.restart();
  expect(await f.decide("inspect")).toEqual({
    origin: "http://localhost:8888",
    standard: false,
  });
  await f.decide("allow");
  expect(f.session["moksha-site-pending"]).toBeUndefined();
  expect(f.api.tabs.sendMessage).toHaveBeenCalledWith(
    1,
    {
      type: "moksha-site-access-result",
      session: "document-session",
      allowed: true,
    },
    { frameId: 0 },
  );
  await f.connect("http://localhost:8888");
  expect(f.websites.attach).toHaveBeenCalledOnce();
  expect(f.openWallet).not.toHaveBeenCalled();
  await expect(
    f.send(
      { type: "moksha-site-decision", id, action: "allow" },
      f.prompt().sender,
    ),
  ).rejects.toThrow("expired");
});

it("rejects expired approvals and allows a fresh request", async () => {
  const f = fixture();
  await f.connect("http://localhost:8888");
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 120_001);
  try {
    f.restart();
    await expect(f.decide("allow")).rejects.toThrow("expired");
    expect(f.websites.attach).not.toHaveBeenCalled();
    expect(await f.connect("http://localhost:8889")).toEqual({
      pending: true,
      state: "permission_pending",
    });
    expect(await f.decide("inspect")).toEqual({
      origin: "http://localhost:8889",
      standard: false,
    });
  } finally {
    clock.mockRestore();
  }
});

it("handles closing a pending warning after background suspension", async () => {
  const f = fixture();
  await f.connect("http://localhost:8888");
  f.restart();
  f.closePrompt();
  await vi.waitFor(() =>
    expect(f.session["moksha-site-pending"]).toBeUndefined(),
  );
  expect(f.websites.attach).not.toHaveBeenCalled();
  expect(await f.connect("http://localhost:8889")).toEqual({
    pending: true,
    state: "permission_pending",
  });
});

const grants = (session: Record<string, unknown>) =>
  Object.keys(session).filter((key) => key.startsWith("moksha-site:"));

it("denies a warning that closes before Firefox reports its window", async () => {
  const f = fixture();
  let created!: (window: { id: number }) => void;
  f.api.windows.create.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        created = resolve;
      }),
  );
  const connection = f.connect("http://localhost:8888");
  await vi.waitFor(() => expect(f.api.windows.create).toHaveBeenCalledOnce());
  f.closePrompt();
  created({ id: 7 });

  expect(await connection).toEqual({
    pending: true,
    state: "permission_pending",
  });
  await vi.waitFor(() =>
    expect(f.session["moksha-site-pending"]).toBeUndefined(),
  );
  expect(f.api.tabs.sendMessage).toHaveBeenCalledOnce();
  expect(f.api.tabs.sendMessage).toHaveBeenCalledWith(
    1,
    expect.objectContaining({ allowed: false }),
    { frameId: 0 },
  );
  expect(grants(f.session)).toEqual([]);
  expect(f.websites.attach).not.toHaveBeenCalled();
});

it("grants nothing for an allow that arrives after its warning closed", async () => {
  const f = fixture();
  await f.connect("http://localhost:8888");
  const { id, sender } = f.prompt();
  f.closePrompt();
  await expect(
    f.send({ type: "moksha-site-decision", id, action: "allow" }, sender),
  ).rejects.toThrow("expired");

  expect(grants(f.session)).toEqual([]);
  expect(f.api.tabs.sendMessage).toHaveBeenCalledOnce();
  expect(f.api.tabs.sendMessage).toHaveBeenCalledWith(
    1,
    expect.objectContaining({ allowed: false }),
    { frameId: 0 },
  );
  expect(f.websites.attach).not.toHaveBeenCalled();
});

it("keeps the warning when another window closes", async () => {
  const f = fixture();
  await f.connect("http://localhost:8888");
  f.closeWindow(99);
  await new Promise((resolve) => setTimeout(resolve));

  expect(f.session["moksha-site-pending"]).toMatchObject({ windowId: 7 });
  expect(f.api.tabs.sendMessage).not.toHaveBeenCalled();
  await f.decide("allow");
  expect(grants(f.session)).toEqual([
    "moksha-site:normal:http://localhost:8888",
  ]);
});

it("opens only one warning for simultaneous unknown-site requests", async () => {
  const f = fixture();
  const results = await Promise.allSettled([
    f.connect("http://localhost:8890"),
    f.connect("http://localhost:8891"),
  ]);
  expect(
    results.filter((result) => result.status === "fulfilled"),
  ).toHaveLength(1);
  expect(f.api.windows.create).toHaveBeenCalledOnce();
});

it("revokes live connections even if a pending request's tab has closed", async () => {
  const f = fixture();
  await f.connect("http://localhost:8888");
  f.api.tabs.sendMessage.mockRejectedValue(
    new Error("Receiving end does not exist"),
  );
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await expect(
      f.send(
        {
          type: "moksha-set-site",
          origin: "http://localhost:8888",
          privateWindow: false,
          enabled: false,
        },
        walletSender,
      ),
    ).resolves.toEqual({ ok: true });
    expect(logged).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Receiving end does not exist" }),
    );
  } finally {
    logged.mockRestore();
  }
  expect(f.websites.closeSites).toHaveBeenCalledWith({
    origin: "http://localhost:8888",
    privateWindow: false,
  });
});

it("commits an approved permission when its requesting document has gone", async () => {
  const f = fixture();
  await f.connect("http://localhost:8888");
  f.api.tabs.sendMessage.mockRejectedValue(
    new Error("Receiving end does not exist"),
  );
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await expect(f.decide("allow")).resolves.toEqual({ ok: true });
    expect(f.session["moksha-site:normal:http://localhost:8888"]).toBe(true);
    expect(f.session["moksha-site-pending"]).toBeUndefined();
    expect(logged).toHaveBeenCalledOnce();
  } finally {
    logged.mockRestore();
  }
});

it("keeps one warning and notifies the reloaded document after approval", async () => {
  const f = fixture();
  await f.connect("http://localhost:8888/swaps");
  f.restart();
  await expect(
    f.connect(
      "http://localhost:8888/swaps",
      {},
      {
        session: "reloaded-document",
      },
    ),
  ).resolves.toEqual({ pending: true, state: "permission_pending" });
  expect(f.api.windows.create).toHaveBeenCalledOnce();
  await f.decide("allow");
  expect(f.api.tabs.sendMessage).toHaveBeenCalledWith(
    1,
    {
      type: "moksha-site-access-result",
      session: "reloaded-document",
      allowed: true,
    },
    { frameId: 0 },
  );
});

it.each([
  ["http://localhost:8892/swaps", { tab: { id: 1 } }],
  ["http://localhost:8888/swaps", { tab: { id: 2 } }],
])(
  "does not replace a pending warning with a different document scope: %s",
  async (url, sender) => {
    const f = fixture();
    await f.connect("http://localhost:8888/swaps");
    await expect(
      f.connect(url, sender, { session: "other-document" }),
    ).rejects.toThrow("Another website is waiting");
    await f.decide("allow");
    expect(f.api.tabs.sendMessage).toHaveBeenCalledWith(
      1,
      {
        type: "moksha-site-access-result",
        session: "document-session",
        allowed: true,
      },
      { frameId: 0 },
    );
  },
);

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
  expect(f.api.tabs.query).not.toHaveBeenCalled();
});

it("reports a waiting request only to the window kind that made it", async () => {
  const f = fixture();
  const probe = (incognito: boolean) =>
    f.connect(
      "http://localhost:8888",
      { tab: { id: 2, incognito } },
      { probe: true },
    );
  await f.connect("http://localhost:8888");
  expect(await probe(false)).toEqual({ state: "permission_pending" });
  expect(await probe(true)).toEqual({ state: "permission_required" });
});

it("lets a disabled site open management without granting access to the wallet", async () => {
  const f = fixture();
  const sender = {
    id: "moksha",
    frameId: 0,
    url: "http://localhost:8893/swap",
    tab: { id: 1 },
  };
  await f.send({ type: "moksha-open-wallet" }, sender);
  expect(f.openWallet).toHaveBeenCalledOnce();
  expect(f.session["moksha-site-seen:normal:http://localhost:8893"]).toEqual({
    origin: "http://localhost:8893",
    url: "http://localhost:8893/swap",
    privateWindow: false,
  });
  expect(f.session["moksha-site:normal:http://localhost:8893"]).toBeUndefined();
  expect(await f.connect(sender.url, {}, { probe: true })).toEqual({
    state: "permission_required",
  });
  expect(f.api.tabs.sendMessage).not.toHaveBeenCalled();
});

it("orders revocation after attach dispatch without waiting for the attach reply", async () => {
  const f = fixture(["https://demo-mainnet.eigenwallet.org"]);
  f.session["moksha-site:normal:https://demo-mainnet.eigenwallet.org"] = true;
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
  const revoke = f.send(
    {
      type: "moksha-set-site",
      origin: "https://demo-mainnet.eigenwallet.org",
      privateWindow: false,
      enabled: false,
    },
    {
      id: "moksha",
      url: "moz-extension://wallet/index.html",
      frameId: 0,
      tab: { id: 3 },
    },
  );
  release();
  await revoke;
  expect(order).toEqual(["attach", "close"]);
  finishAttach();
  await connection;
});

it("focuses an existing website tab without opening a duplicate", async () => {
  const f = fixture(["https://swap.test"]);
  f.api.tabs.query.mockResolvedValue([
    { id: 3, windowId: 7, url: "https://swap.test/offer" },
  ]);
  await f.send(
    { type: "moksha-open-site", origin: "https://swap.test" },
    walletSender,
  );
  expect(f.api.tabs.query).toHaveBeenCalledWith({});
  expect(f.api.tabs.update).toHaveBeenCalledWith(3, { active: true });
  expect(f.api.windows.update).toHaveBeenCalledWith(7, { focused: true });
  expect(f.api.tabs.create).not.toHaveBeenCalled();
});
it("opens a missing known site in the wallet window and refuses arbitrary origins", async () => {
  const f = fixture(["https://swap.test"]);
  f.api.tabs.query.mockResolvedValue([]);
  await f.send(
    { type: "moksha-open-site", origin: "https://swap.test" },
    walletSender,
  );
  expect(f.api.tabs.create).toHaveBeenCalledWith({
    url: "https://swap.test",
    windowId: 7,
    active: true,
  });
  await expect(
    f.send(
      { type: "moksha-open-site", origin: "https://evil.test" },
      walletSender,
    ),
  ).rejects.toThrow("does not allow");
  expect(f.api.tabs.create).toHaveBeenCalledOnce();
});

const promptSender = {
  id: "moksha",
  url: "moz-extension://wallet/index.html?prompt",
  frameId: 0,
  tab: { id: 5, windowId: 9, incognito: false },
};

it("opens a missing site from the popup window in a browser window", async () => {
  const f = fixture(["https://swap.test"]);
  f.api.tabs.query.mockResolvedValue([]);
  expect(
    await f.send(
      { type: "moksha-open-site", origin: "https://swap.test" },
      promptSender,
    ),
  ).toEqual({ ok: true });
  expect(f.api.tabs.create).toHaveBeenCalledWith({
    url: "https://swap.test",
    active: true,
  });
  expect(f.api.windows.update).toHaveBeenCalledWith(30, { focused: true });
});

it("focuses an open site from the popup window", async () => {
  const f = fixture(["https://swap.test"]);
  f.api.tabs.query.mockResolvedValue([
    { id: 3, windowId: 7, url: "https://swap.test/offer" },
  ]);
  expect(
    await f.send(
      { type: "moksha-open-site", origin: "https://swap.test" },
      promptSender,
    ),
  ).toEqual({ ok: true });
  expect(f.api.tabs.update).toHaveBeenCalledWith(3, { active: true });
  expect(f.api.windows.update).toHaveBeenCalledWith(7, { focused: true });
  expect(f.api.tabs.create).not.toHaveBeenCalled();
});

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
    "the site permission page",
    { ...walletSender, url: "moz-extension://wallet/site-permission.html" },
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

it("opens only an enabled copy of the site across normal and private windows", async () => {
  const f = fixture(["https://swap.test"]);
  f.session["moksha-site-disabled:normal:https://swap.test"] = true;
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: "https://swap.test/", incognito: false },
    { id: 2, windowId: 8, url: "https://swap.test/", incognito: true },
  ]);
  await f.send(
    { type: "moksha-open-site", origin: "https://swap.test" },
    walletSender,
  );
  expect(f.api.tabs.update).toHaveBeenCalledWith(2, { active: true });
  expect(f.api.windows.update).toHaveBeenCalledWith(8, { focused: true });
  f.api.tabs.query.mockResolvedValue([]);
  await expect(
    f.send(
      { type: "moksha-open-site", origin: "https://swap.test" },
      walletSender,
    ),
  ).rejects.toThrow("Enable this website");
  expect(f.api.tabs.create).not.toHaveBeenCalled();
});
it("matches localhost origins including the port without a URL match pattern", async () => {
  const f = fixture();
  const origin = "http://localhost:5173";
  f.session["moksha-site:normal:" + origin] = true;
  f.api.tabs.query.mockResolvedValue([
    { id: 1, windowId: 7, url: "http://localhost:5174/" },
    { id: 2, windowId: 7, url: origin + "/offer" },
  ]);
  await f.send({ type: "moksha-open-site", origin }, walletSender);
  expect(f.api.tabs.update).toHaveBeenCalledWith(2, { active: true });
});
