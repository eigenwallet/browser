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
      update: vi.fn(async (_id: number, _options: object) => ({})),
      remove: vi.fn(async (_id: number) => {}),
      onRemoved: { addListener: vi.fn() },
    },
    storage: {
      session: {
        get: vi.fn(async () => ({})),
        set: vi.fn(async () => {}),
        remove: vi.fn(async () => {}),
      },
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

async function promptOpen(pending = false) {
  const browser = stubBrowser([]);
  const removed: ((windowId: number) => void)[] = [];
  const messages: ((
    message: Record<string, unknown> | undefined,
    sender: ExtensionSender,
  ) => Promise<unknown> | undefined)[] = [];
  browser.windows.onRemoved.addListener.mockImplementation((listener) =>
    removed.push(listener),
  );
  browser.runtime.onMessage.addListener.mockImplementation((listener) =>
    messages.push(listener),
  );
  const background = await import("../firefox/background");
  background.installBackground({
    standardOrigins: [],
    defaultSites: [],
    network: "testnet",
    development: false,
    siteMatches: [],
    websites: new Promise(() => {}),
  });
  const questions = {
    pending: vi.fn(() => pending),
    cancel: vi.fn(async () => {}),
  };
  background.setPromptQuestions(questions);
  await background.openPrompt();
  const { windows } = browser;
  const close = async (windowId: number) => {
    for (const listener of removed) listener(windowId);
    await new Promise((resolve) => setTimeout(resolve));
  };
  const promptSender = {
    id: "moksha",
    url: "moz-extension://test/index.html?prompt",
    frameId: 0,
    tab: { id: 3, windowId: 9, incognito: false },
  };
  const askToClose = async (sender: ExtensionSender = promptSender) => {
    const answers = messages
      .map((listener) => listener({ type: "moksha-prompt-idle" }, sender))
      .filter((answer) => answer !== undefined);
    expect(answers).toHaveLength(1);
    return answers[0];
  };
  return { background, windows, questions, close, askToClose };
}

it("cancels the questions once when the person closes the prompt window", async () => {
  const { questions, close } = await promptOpen(true);

  await close(5);
  expect(questions.cancel).not.toHaveBeenCalled();

  await close(9);
  await close(9);
  expect(questions.cancel).toHaveBeenCalledOnce();
});

it("closes an idle prompt window itself, and that close cancels nothing", async () => {
  const { background, windows, questions, close, askToClose } =
    await promptOpen(false);

  expect(await askToClose()).toEqual({ closed: true });
  expect(windows.remove).toHaveBeenCalledWith(9);
  await close(9);
  expect(questions.cancel).not.toHaveBeenCalled();

  await background.openPrompt();
  expect(windows.create).toHaveBeenCalledTimes(2);
});

it("keeps an idle prompt window open for a question that arrived meanwhile", async () => {
  const { windows, questions, close, askToClose } = await promptOpen(true);

  expect(await askToClose()).toEqual({ closed: false });
  expect(windows.remove).not.toHaveBeenCalled();

  await close(9);
  expect(questions.cancel).toHaveBeenCalledOnce();
});

it("lets only the prompt window ask to close itself", async () => {
  const { windows, askToClose } = await promptOpen(false);

  await expect(
    askToClose({
      id: "moksha",
      url: "moz-extension://test/index.html",
      frameId: 0,
      tab: { id: 3, windowId: 9, incognito: false },
    }),
  ).rejects.toThrow("Only the prompt window");
  expect(windows.remove).not.toHaveBeenCalled();
});

it("does not count raising the prompt window as a close", async () => {
  const { background, windows, questions } = await promptOpen(true);
  windows.update.mockClear();

  await background.openPrompt();

  expect(windows.update.mock.calls).toEqual([
    [9, { state: "minimized" }],
    [9, { state: "normal", focused: true }],
  ]);
  expect(questions.cancel).not.toHaveBeenCalled();
});

it("cancels once when the person closes the window while it is raised", async () => {
  const { background, windows, questions, close } = await promptOpen(true);
  windows.update.mockImplementation(async (_id, options: object) => {
    if ("state" in options && options.state === "normal") {
      await close(9);
      throw new Error("Invalid window ID: 9");
    }
    return {};
  });

  await expect(background.openPrompt()).rejects.toThrow("Invalid window ID");
  expect(questions.cancel).toHaveBeenCalledOnce();

  windows.update.mockResolvedValue({});
  await background.openPrompt();
  expect(windows.create).toHaveBeenCalledTimes(2);
  expect(questions.cancel).toHaveBeenCalledOnce();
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
  expect(browser.runtime.onMessage.addListener).toHaveBeenCalledTimes(2);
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
