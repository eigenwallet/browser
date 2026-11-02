import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

function stubBrowser(tabs: { id: number; windowId: number }[]) {
  const browser = {
    runtime: {
      id: "moksha",
      getURL: (path: string) => `moz-extension://test/${path}`,
      onMessage: { addListener: vi.fn() },
    },
    tabs: {
      query: vi.fn(async ({ url }: { url: unknown }) =>
        Array.isArray(url) ? [{ id: 4, windowId: 1 }] : tabs,
      ),
      create: vi.fn(async () => ({ id: 8, windowId: 2 })),
      update: vi.fn(async () => ({})),
    },
    windows: {
      create: vi.fn(async () => ({ id: 9 })),
      get: vi.fn(async () => ({ focused: false })),
      getLastFocused: vi.fn(async () => ({ left: 0, top: 0, width: 1000 })),
      update: vi.fn(async () => ({})),
      onRemoved: { addListener: vi.fn() },
    },
    scripting: { executeScript: vi.fn(async () => []) },
    browserAction: { onClicked: { addListener: vi.fn() } },
  };
  vi.stubGlobal("browser", browser);
  return browser;
}

it.each([false, true])(
  "opens or reuses the wallet tab (existing=%s)",
  async (existing) => {
    const browser = stubBrowser(existing ? [{ id: 7, windowId: 2 }] : []);
    const { openMoksha } = await import("../firefox/background");
    await openMoksha();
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

it("brings an open popup that is behind other windows to the front", async () => {
  const browser = stubBrowser([]);
  const { openPrompt } = await import("../firefox/background");
  await openPrompt();
  browser.windows.update.mockClear();

  await openPrompt();

  expect(browser.windows.update.mock.calls).toEqual([
    [9, { state: "minimized" }],
    [9, { state: "normal", focused: true }],
  ]);
  expect(browser.windows.create).toHaveBeenCalledTimes(1);
});

it("leaves an open popup alone when it is already in front", async () => {
  const browser = stubBrowser([]);
  const { openPrompt } = await import("../firefox/background");
  await openPrompt();
  browser.windows.update.mockClear();
  browser.windows.get.mockResolvedValue({ focused: true });

  await openPrompt();

  expect(browser.windows.update).not.toHaveBeenCalled();
  expect(browser.windows.create).toHaveBeenCalledTimes(1);
});

it("honors a focus request arriving during a passive wallet open", async () => {
  const browser = stubBrowser([]);
  let found!: (tabs: { id: number; windowId: number }[]) => void;
  browser.tabs.query.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        found = resolve;
      }),
  );
  const { openMoksha } = await import("../firefox/background");
  const passive = openMoksha(false);
  const interactive = openMoksha(true);
  found([{ id: 7, windowId: 2 }]);
  await Promise.all([passive, interactive]);
  expect(browser.tabs.update).toHaveBeenCalledOnce();
  expect(browser.tabs.update).toHaveBeenCalledWith(7, { active: true });
  expect(browser.windows.update).toHaveBeenCalledWith(2, { focused: true });
  expect(browser.tabs.create).not.toHaveBeenCalled();
});

it("registers the toolbar button and reaches open swap pages without opening a wallet tab", async () => {
  const browser = stubBrowser([]);
  const { installBackground } = await import("../firefox/background");
  installBackground({
    standardOrigins: [],
    defaultSites: [],
    network: "testnet",
    development: false,
    siteMatches: ["https://swap.test/*"],
    websites: new Promise(() => {}),
  });
  expect(browser.runtime.onMessage.addListener).toHaveBeenCalledOnce();
  await vi.waitFor(() =>
    expect(browser.scripting.executeScript).toHaveBeenCalledWith({
      target: { tabId: 4, frameIds: [0] },
      files: ["content.js"],
    }),
  );
  expect(browser.tabs.query).toHaveBeenCalledWith({
    url: ["https://swap.test/*"],
  });
  expect(browser.tabs.create).not.toHaveBeenCalled();
  const [open] = browser.browserAction.onClicked.addListener.mock.calls[0] as [
    () => void,
  ];
  open();
  await vi.waitFor(() =>
    expect(browser.tabs.create).toHaveBeenCalledWith({
      url: "moz-extension://test/index.html",
      active: true,
    }),
  );
});
