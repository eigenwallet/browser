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
    // @ts-expect-error No generated declaration is needed for the packaged script.
    const { openMoksha } = await import("../firefox/background.js");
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

it("honors a focus request arriving during a passive wallet open", async () => {
  const browser = stubBrowser([]);
  let found!: (tabs: { id: number; windowId: number }[]) => void;
  browser.tabs.query.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        found = resolve;
      }),
  );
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

it("registers the toolbar button and reaches open swap pages without opening a wallet tab", async () => {
  const browser = stubBrowser([]);
  // @ts-expect-error Packaged directly by Firefox.
  const { installBackground } = await import("../firefox/background.js");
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
