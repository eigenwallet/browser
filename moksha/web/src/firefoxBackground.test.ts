import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each([false, true])(
  "opens or reuses the wallet tab (existing=%s)",
  async (existing) => {
    const browser = {
      runtime: {
        getURL: () => "moz-extension://test/index.html",
        onMessage: { addListener: vi.fn() },
        onInstalled: { addListener: vi.fn() },
        onStartup: { addListener: vi.fn() },
        onConnect: { addListener: vi.fn() },
      },
      storage: {
        session: {
          get: vi.fn(async () => ({})),
          set: vi.fn(async () => undefined),
        },
      },
      tabs: {
        query: vi
          .fn()
          .mockResolvedValue(existing ? [{ id: 7, windowId: 2 }] : []),
        create: vi.fn().mockResolvedValue({ id: 8, windowId: 2 }),
        update: vi.fn().mockResolvedValue({}),
      },
      windows: {
        update: vi.fn().mockResolvedValue({}),
        onRemoved: { addListener: vi.fn() },
      },
      scripting: { executeScript: vi.fn(async () => []) },
      action: { onClicked: { addListener: vi.fn() } },
    };
    vi.stubGlobal("browser", browser);
    // @ts-expect-error No generated declaration is needed for the packaged script.
    const { openMoksha } = await import("../firefox/background.js");
    await openMoksha();
    expect(browser.tabs.query).toHaveBeenCalledWith({
      url: ["http://localhost/*", "http://127.0.0.1/*"],
    });
    expect(browser.tabs.query).toHaveBeenCalledWith({
      url: "moz-extension://test/index.html",
    });
    if (!existing) {
      expect(browser.tabs.create).toHaveBeenCalledWith({
        url: "moz-extension://test/index.html",
        active: true,
      });
      expect(browser.tabs.update).toHaveBeenCalledWith(8, { active: true });
      return;
    }
    expect(browser.tabs.create).not.toHaveBeenCalled();
    expect(browser.tabs.update).toHaveBeenCalledWith(7, { active: true });
    expect(browser.windows.update).toHaveBeenCalledWith(2, { focused: true });
  },
);

it("honors a focus request arriving during a passive wallet open", async () => {
  let found!: (tabs: { id: number; windowId: number }[]) => void;
  const browser = {
    runtime: {
      getURL: () => "moz-extension://test/index.html",
      onMessage: { addListener: vi.fn() },
      onInstalled: { addListener: vi.fn() },
      onStartup: { addListener: vi.fn() },
      onConnect: { addListener: vi.fn() },
    },
    storage: {
      session: {
        get: vi.fn(async () => ({})),
        set: vi.fn(async () => undefined),
      },
    },
    tabs: {
      query: vi.fn(({ url }: { url: unknown }) =>
        Array.isArray(url)
          ? Promise.resolve([])
          : new Promise((resolve) => {
              found = resolve;
            }),
      ),
      create: vi.fn(),
      update: vi.fn(async () => ({})),
    },
    windows: {
      update: vi.fn(async () => ({})),
      onRemoved: { addListener: vi.fn() },
    },
    scripting: { executeScript: vi.fn() },
    action: { onClicked: { addListener: vi.fn() } },
  };
  vi.stubGlobal("browser", browser);
  // @ts-expect-error Packaged directly by Firefox.
  const { openMoksha } = await import("../firefox/background.js");
  const passive = openMoksha(false);
  const interactive = openMoksha(true);
  found([{ id: 7, windowId: 2 }]);
  await Promise.all([passive, interactive]);
  expect(browser.tabs.update).toHaveBeenCalledOnce();
  expect(browser.tabs.update).toHaveBeenCalledWith(7, { active: true });
  expect(browser.windows.update).toHaveBeenCalledWith(2, { focused: true });
  expect(browser.tabs.create).not.toHaveBeenCalled();
});

it("reuses a replacement tab while it is loading and the previous owner record is stale", async () => {
  const session: Record<string, unknown> = {
    "moksha-wallet-owner": { tabId: 5, session: "old" },
  };
  let tabs: { id: number; windowId: number }[] = [];
  const browser = {
    runtime: {
      getURL: () => "moz-extension://test/index.html",
      onMessage: { addListener: vi.fn() },
      onInstalled: { addListener: vi.fn() },
      onStartup: { addListener: vi.fn() },
      onConnect: { addListener: vi.fn() },
    },
    storage: {
      session: {
        get: vi.fn(async () => ({ ...session })),
        set: vi.fn(async (values: object) => {
          Object.assign(session, values);
        }),
      },
    },
    tabs: {
      query: vi.fn(async ({ url }: { url: unknown }) =>
        Array.isArray(url) ? [] : tabs,
      ),
      create: vi.fn(async () => {
        const tab = { id: 9, windowId: 2 };
        tabs = [tab];
        return tab;
      }),
      update: vi.fn(async () => ({})),
    },
    windows: {
      update: vi.fn(async () => ({})),
      onRemoved: { addListener: vi.fn() },
    },
    scripting: { executeScript: vi.fn() },
    action: { onClicked: { addListener: vi.fn() } },
  };
  vi.stubGlobal("browser", browser);
  // @ts-expect-error Packaged directly by Firefox.
  const { openMoksha } = await import("../firefox/background.js");
  await openMoksha(false);
  await openMoksha(true);
  expect(browser.tabs.create).toHaveBeenCalledOnce();
  expect(browser.tabs.update).toHaveBeenCalledWith(9, { active: true });
});
