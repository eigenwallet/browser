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
      getManifest: () => ({ permissions: [] }),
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
      create: vi.fn(async () => ({ id: 9, width: 600 })),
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
    scripting: {
      executeScript: vi.fn(async () => []),
      getRegisteredContentScripts: vi.fn(async () => []),
      registerContentScripts: vi.fn(async () => {}),
      unregisterContentScripts: vi.fn(async () => {}),
    },
    permissions: {
      contains: vi.fn(async () => true),
      remove: vi.fn(async () => true),
      getAll: vi.fn(async () => ({ origins: [] })),
      onRemoved: { addListener: vi.fn() },
    },
    browserAction: { onClicked: { addListener: vi.fn() } },
  };
  vi.stubGlobal("browser", browser);
  return browser;
}

it("leaves an open popup alone when it is already in front", async () => {
  const browser = stubBrowser([]);
  const { openPrompt } = await import("../firefox/background");
  await openPrompt();
  expect(browser.windows.update).toHaveBeenCalledWith(9, { left: 400, top: 0 });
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
    siteMatches: [],
    websites: new Promise(() => {}),
  });
  const questions = {
    pending: vi.fn(() => pending),
    waiting: vi.fn((): string[] => []),
    cancel: vi.fn(async (_shown: ReadonlySet<string>) => {}),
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
  const send = async (
    message: Record<string, unknown>,
    sender: ExtensionSender,
  ) => {
    const answers = messages
      .map((listener) => listener(message, sender))
      .filter((answer) => answer !== undefined);
    expect(answers).toHaveLength(1);
    return answers[0];
  };
  const askToClose = (sender: ExtensionSender = promptSender) =>
    send({ type: "moksha-prompt-idle" }, sender);
  const show = (ids: unknown, sender: ExtensionSender = promptSender) =>
    send({ type: "moksha-prompt-shown", ids }, sender);
  return { background, windows, questions, close, askToClose, show };
}

it("cancels the steps it showed, once, when the person closes the prompt window", async () => {
  const { questions, close, show } = await promptOpen(true);
  expect(await show(["review-1"])).toEqual({ tracked: true });
  expect(await show(["offer-1"])).toEqual({ tracked: true });

  await close(5);
  expect(questions.cancel).not.toHaveBeenCalled();

  await close(9);
  await close(9);
  expect(questions.cancel).toHaveBeenCalledOnce();
  expect(questions.cancel).toHaveBeenCalledWith(
    new Set(["review-1", "offer-1"]),
  );
});

it("leaves a step that arrived before the delayed close event, and opens a new window for it", async () => {
  const { windows, questions, close, show } = await promptOpen(true);
  await show(["review-1"]);
  questions.waiting.mockReturnValue(["review-1", "review-2"]);
  questions.cancel.mockImplementation(async () => {
    questions.waiting.mockReturnValue(["review-2"]);
  });

  await close(9);

  expect(questions.cancel).toHaveBeenCalledOnce();
  expect(questions.cancel).toHaveBeenCalledWith(new Set(["review-1"]));
  expect(windows.create).toHaveBeenCalledTimes(2);
});

it("opens a new window for an unshown step even when a cancel fails, and reports the failure", async () => {
  const { windows, questions, close, show } = await promptOpen(true);
  await show(["swap-a"]);
  questions.cancel.mockRejectedValue(
    new Error("No swap-start step is pending"),
  );
  questions.waiting.mockReturnValue(["offer-b"]);
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});

  await close(9);

  expect(windows.create).toHaveBeenCalledTimes(2);
  expect(logged).toHaveBeenCalledOnce();
  const [message, error] = logged.mock.calls[0] as [string, AggregateError];
  expect(message).toContain("Could not cancel");
  expect(error.errors.map(String)).toEqual([
    "Error: No swap-start step is pending",
  ]);
});

it("opens no new window when every waiting step was shown", async () => {
  const { windows, questions, close, show } = await promptOpen(true);
  await show(["review-1"]);
  questions.waiting.mockReturnValue(["review-1"]);

  await close(9);

  expect(windows.create).toHaveBeenCalledOnce();
});

it("accepts step reports only from the tracked prompt window", async () => {
  const { questions, close, show } = await promptOpen(true);
  const other = {
    id: "moksha",
    url: "moz-extension://test/index.html?prompt",
    frameId: 0,
    tab: { id: 4, windowId: 12, incognito: false },
  };
  expect(await show(["review-1"], other)).toEqual({ tracked: false });
  await expect(
    show(["review-1"], { ...other, url: "moz-extension://test/index.html" }),
  ).rejects.toThrow("Only the prompt window");
  await expect(show("review-1")).rejects.toThrow("Invalid list");
  await expect(show([7])).rejects.toThrow("Invalid list");

  await close(9);
  expect(questions.cancel).toHaveBeenCalledWith(new Set());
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

it("opens a new window for the step that was being raised when the window closed", async () => {
  const { background, windows, questions, close, show } =
    await promptOpen(true);
  await show(["review-1"]);
  questions.waiting.mockReturnValue(["review-2"]);
  windows.update.mockImplementation(async (_id, options: object) => {
    if ("state" in options && options.state === "normal") {
      void close(9);
      await new Promise((resolve) => setTimeout(resolve));
      throw new Error("Invalid window ID: 9");
    }
    return {};
  });

  await expect(background.openPrompt()).rejects.toThrow("Invalid window ID");
  await vi.waitFor(() => expect(windows.create).toHaveBeenCalledTimes(2));
  expect(questions.cancel).toHaveBeenCalledWith(new Set(["review-1"]));
});

it("reaches open swap pages without opening a wallet tab, and the toolbar button opens one", async () => {
  const browser = stubBrowser([]);
  const { installBackground } = await import("../firefox/background");
  installBackground({
    standardOrigins: [],
    defaultSites: [],
    network: "testnet",
    siteMatches: ["https://swap.test/*"],
    websites: new Promise(() => {}),
  });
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
