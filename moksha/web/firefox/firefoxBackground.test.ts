import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

const storageArea = () => ({
  get: vi.fn(async () => ({})),
  set: vi.fn(async () => {}),
  remove: vi.fn(async () => {}),
});

function stubBrowser(tabs: { id: number; windowId: number }[]) {
  const browser = {
    runtime: {
      id: "moksha",
      getURL: (path: string) => `moz-extension://test/${path}`,
      sendMessage: vi.fn<(message: Record<string, unknown>) => Promise<unknown>>(),
      getManifest: () => ({ permissions: [] }),
      onMessage: { addListener: vi.fn() },
      onConnect: { addListener: vi.fn() },
    },
    tabs: {
      query: vi.fn(async ({ url }: { url?: unknown }) =>
        url === undefined
          ? [{ id: 4, windowId: 1, url: "https://swap.test/offer" }]
          : tabs,
      ),
      sendMessage: vi.fn(async () => {
        throw new Error("Receiving end does not exist");
      }),
      remove: vi.fn(async (_id: number) => {}),
      create: vi.fn(async () => ({ id: 8, windowId: 2 })),
      update: vi.fn(async () => ({})),
      onUpdated: { addListener: vi.fn() },
      onRemoved: { addListener: vi.fn() },
    },
    windows: {
      create: vi.fn(async (): Promise<{ id: number; width?: number }> => ({
        id: 9,
        width: 600,
      })),
      get: vi.fn(async () => ({ focused: false })),
      getLastFocused: vi.fn(async () => ({ left: 0, top: 0, width: 1000 })),
      update: vi.fn(async (_id: number, _options: object) => ({})),
      remove: vi.fn(async (_id: number) => {}),
      onRemoved: { addListener: vi.fn() },
    },
    storage: { local: storageArea(), session: storageArea() },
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

it("leaves Chrome's fitted popup in place at the requested width", async () => {
  vi.stubEnv("VITE_EXTENSION_BROWSER", "chrome");
  const browser = stubBrowser([]);
  browser.windows.getLastFocused.mockResolvedValue({
    left: 400,
    top: 100,
    width: 1050,
  });
  const fitted = { focused: true, width: 420, left: 945, top: 20 };
  browser.windows.get.mockResolvedValue(fitted);
  const { openPrompt } = await import("./background");
  await openPrompt();
  expect(browser.windows.create).toHaveBeenCalledWith(
    expect.objectContaining({ left: 1030, top: 100 }),
  );
  expect(browser.windows.update).not.toHaveBeenCalled();
});

it("keeps Chrome's vertical adjustment when aligning a resized popup", async () => {
  vi.stubEnv("VITE_EXTENSION_BROWSER", "chrome");
  const browser = stubBrowser([]);
  browser.windows.getLastFocused.mockResolvedValue({
    left: 50,
    top: 200,
    width: 1050,
  });
  const resized = { focused: true, width: 800, top: 20 };
  browser.windows.get.mockResolvedValue(resized);
  browser.windows.update.mockRejectedValueOnce(
    new Error(
      "Invalid value for bounds. Bounds must be at least 50% within visible screen space.",
    ),
  );
  const { openPrompt } = await import("./background");
  await openPrompt();
  expect(browser.windows.create).toHaveBeenCalledWith(
    expect.objectContaining({ left: 680, top: 200 }),
  );
  expect(browser.windows.update.mock.calls).toEqual([
    [9, { left: 300 }],
    [9, { left: 50 }],
  ]);
});

it("leaves an open popup alone when it is already in front", async () => {
  const browser = stubBrowser([]);
  const { openPrompt } = await import("./background");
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
  const { openMoksha } = await import("./background");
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
  const background = await import("./background");
  background.installBackground({
    standardOrigins: [],
    defaultOrigins: [],
    installOrigins: [],
    network: "testnet",
    development: false,
    grantLoopback: false,
    widgets: new Promise(() => {}),
    reportFailure: async () => {},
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
  vi.stubGlobal("location", { search: "?prompt" });
  const { closeIdlePrompt } = await import("../src/extension/prompt/promptWindow");
  const askToClose = (sender: ExtensionSender = promptSender) => {
    browser.runtime.sendMessage.mockImplementationOnce((message) =>
      send(message, sender),
    );
    return closeIdlePrompt();
  };
  const show = (ids: unknown, sender: ExtensionSender = promptSender) =>
    send({ type: "moksha-prompt-shown", ids }, sender);
  return { background, windows, tabs: browser.tabs, questions, close, askToClose, show };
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
  const { background, windows, tabs, questions, close, askToClose } =
    await promptOpen(false);

  expect(await askToClose()).toEqual({ closed: true });
  expect(tabs.remove).toHaveBeenCalledWith(3);
  expect(windows.remove).not.toHaveBeenCalled();
  await close(9);
  expect(questions.cancel).not.toHaveBeenCalled();

  await background.openPrompt();
  expect(windows.create).toHaveBeenCalledTimes(2);
});

it("keeps an idle prompt window open for a question that arrived meanwhile", async () => {
  const { windows, tabs, questions, close, askToClose } = await promptOpen(true);

  expect(await askToClose()).toEqual({ closed: false });
  expect(tabs.remove).not.toHaveBeenCalled();
  expect(windows.remove).not.toHaveBeenCalled();

  await close(9);
  expect(questions.cancel).toHaveBeenCalledOnce();
});

it("keeps a question that joins an idle window's pending raise", async () => {
  const { background, windows, tabs, questions, askToClose } = await promptOpen();
  const raising = background.openPrompt();
  const closing = askToClose();
  questions.pending.mockReturnValue(true);
  const incoming = background.openPrompt();

  await Promise.all([raising, incoming]);
  expect(await closing).toEqual({ closed: false });
  expect(tabs.remove).not.toHaveBeenCalled();
  expect(windows.remove).not.toHaveBeenCalled();
  expect(windows.create).toHaveBeenCalledOnce();
});

it("lets only the prompt window ask to close itself", async () => {
  const { windows, tabs, askToClose } = await promptOpen(false);

  await expect(
    askToClose({
      id: "moksha",
      url: "moz-extension://test/index.html",
      frameId: 0,
      tab: { id: 3, windowId: 9, incognito: false },
    }),
  ).rejects.toThrow("Only the prompt window");
  expect(tabs.remove).not.toHaveBeenCalled();
  expect(windows.remove).not.toHaveBeenCalled();
});

it("closes only the idle tab outside the tracked prompt window", async () => {
  const { tabs, windows, askToClose, show, close, questions } = await promptOpen();
  await show(["review-1"]);
  await askToClose({
    id: "moksha",
    url: "moz-extension://test/index.html?prompt",
    frameId: 0,
    tab: { id: 4, windowId: 12, incognito: false },
  });
  expect(tabs.remove.mock.calls).toEqual([[4]]);
  expect(windows.remove).not.toHaveBeenCalled();
  await close(9);
  expect(questions.cancel).toHaveBeenCalledWith(new Set(["review-1"]));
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

it("cancels once, and reports no failure, when the person closes the window while it is raised", async () => {
  const { background, windows, questions, close } = await promptOpen(true);
  windows.update.mockImplementation(async (_id, options: object) => {
    if ("state" in options && options.state === "normal") {
      await close(9);
      windows.get.mockRejectedValue(new Error("Invalid window ID: 9"));
      throw new Error("An unexpected error occurred");
    }
    return {};
  });

  await background.openPrompt();
  expect(questions.cancel).toHaveBeenCalledOnce();

  windows.update.mockResolvedValue({});
  await background.openPrompt();
  expect(windows.create).toHaveBeenCalledTimes(2);
  expect(questions.cancel).toHaveBeenCalledOnce();
});

it.each([["Invalid window ID: 9"], ["No window with id: 9."]])(
  "opens a new window for the step that was being raised when the window closed (%s)",
  async (gone: string) => {
  const { background, windows, questions, close, show } =
    await promptOpen(true);
  await show(["review-1"]);
  questions.waiting.mockReturnValue(["review-2"]);
  windows.update.mockImplementation(async (_id, options: object) => {
    if ("state" in options && options.state === "normal") {
      void close(9);
      await new Promise((resolve) => setTimeout(resolve));
      windows.get.mockRejectedValueOnce(new Error(gone));
      throw new Error(gone);
    }
    return {};
  });

  await background.openPrompt();
  await vi.waitFor(() => expect(windows.create).toHaveBeenCalledTimes(2));
  expect(questions.cancel).toHaveBeenCalledWith(new Set(["review-1"]));
  },
);

it.each([true, false])(
  "checks for unshown steps after a raise finishes (new step waiting: %s)",
  async (waiting) => {
    const { background, windows, questions, close, show } = await promptOpen(true);
    await show(["review-1"]);
    questions.waiting.mockReturnValue(waiting ? [] : ["review-2"]);
    windows.get.mockImplementationOnce(async () => {
      await close(9);
      questions.waiting.mockReturnValue(waiting ? ["review-2"] : []);
      if (waiting) void background.openPrompt();
      return { focused: true };
    });

    await background.openPrompt();
    await new Promise((resolve) => setTimeout(resolve));
    expect(windows.create).toHaveBeenCalledTimes(waiting ? 2 : 1);
    expect(questions.cancel).toHaveBeenCalledOnce();
    expect(questions.cancel).toHaveBeenCalledWith(new Set(["review-1"]));
  },
);

it("opens a replacement before the closed window finishes restoring", async () => {
  const { background, windows, questions, close, show } = await promptOpen(true);
  await show(["review-1"]);
  let finishRestore!: () => void;
  let finishCreate!: () => void;
  windows.update.mockImplementation(async (_id, options) => {
    if ("state" in options && options.state === "normal")
      await new Promise<void>((resolve) => (finishRestore = resolve));
    return {};
  });
  const old = background.openPrompt();
  await vi.waitFor(() => expect(finishRestore).toBeDefined());
  await close(9);
  questions.waiting.mockReturnValue(["review-2"]);
  windows.create.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => (finishCreate = resolve));
    return { id: 10, width: 420 };
  });
  const replacement = background.openPrompt();
  expect(replacement).not.toBe(old);
  await vi.waitFor(() => expect(finishCreate).toBeDefined());

  finishRestore();
  await old;
  expect(background.openPrompt()).toBe(replacement);
  finishCreate();
  await replacement;
  expect(windows.create).toHaveBeenCalledTimes(2);
  expect(questions.cancel).toHaveBeenCalledOnce();
  expect(questions.cancel).toHaveBeenCalledWith(new Set(["review-1"]));
});

it("does not reopen a later dismissed offer when an old raise finishes", async () => {
  const { background, windows, questions, close, show } = await promptOpen(true);
  await show(["offer-a"]);
  let finish!: () => void;
  windows.get.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => (finish = resolve));
    return { focused: true };
  });
  const raising = background.openPrompt();
  await vi.waitFor(() => expect(finish).toBeDefined());
  await close(9);

  windows.create.mockResolvedValueOnce({ id: 10, width: 420 });
  await background.openPrompt();
  await show(["offer-b"], {
    id: "moksha",
    url: "moz-extension://test/index.html?prompt",
    frameId: 0,
    tab: { id: 4, windowId: 10, incognito: false },
  });
  questions.cancel.mockRejectedValueOnce(new Error("Busy"));
  questions.waiting.mockReturnValue(["offer-b"]);
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  await close(10);
  expect(logged).toHaveBeenCalledOnce();
  expect(questions.cancel.mock.calls).toEqual([
    [new Set(["offer-a"])],
    [new Set(["offer-b"])],
  ]);

  finish();
  await raising;
  await new Promise((resolve) => setTimeout(resolve));
  expect(windows.create).toHaveBeenCalledTimes(2);
});

it("reports a raise that fails while the prompt window stays open", async () => {
  const { background, windows, questions } = await promptOpen(true);
  windows.update.mockRejectedValue(new Error("An unexpected error occurred"));

  await expect(background.openPrompt()).rejects.toThrow(
    "An unexpected error occurred",
  );
  expect(questions.cancel).not.toHaveBeenCalled();
});

it("reaches open swap pages without opening a wallet tab, and the toolbar button opens one", async () => {
  const browser = stubBrowser([]);
  const { installBackground } = await import("./background");
  installBackground({
    standardOrigins: ["https://swap.test"],
    defaultOrigins: [],
    installOrigins: [],
    network: "testnet",
    development: false,
    grantLoopback: false,
    widgets: new Promise(() => {}),
    reportFailure: async () => {},
  });
  await vi.waitFor(() =>
    expect(browser.scripting.executeScript).toHaveBeenCalledWith({
      target: { tabId: 4, frameIds: [0] },
      files: ["content.js"],
    }),
  );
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

async function verifyBackground() {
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
  let next = 21;
  browser.windows.create.mockImplementation(async () => ({
    id: next++,
    width: 400,
  }));
  const background = await import("./background");
  background.installBackground({
    standardOrigins: [],
    defaultOrigins: [],
    installOrigins: [],
    network: "testnet",
    development: false,
    grantLoopback: false,
    widgets: new Promise(() => {}),
    reportFailure: async () => {},
  });
  const info = (origin: string) => ({
    origin,
    network: "testnet",
    wallet: "0a1b2c3d (testnet)",
    maker: {
      label: "Tag maker",
      address: "/dns4/maker.test/tcp/443/wss/p2p/12D3KooWMaker",
      peerId: "12D3KooWMaker",
      routes: [
        "/dns4/maker.test/tcp/443/wss/p2p/12D3KooWMaker",
        "/dns4/maker-2.test/tcp/443/wss/p2p/12D3KooWMaker",
      ],
      quoteUrl: "https://maker.test/quote",
    },
  });
  const popupInfo = (request: number) =>
    messages
      .map((listener) =>
        listener(
          { type: "moksha-verify-info" },
          {
            id: "moksha",
            url: `moz-extension://test/verify-widget.html?${request}`,
            frameId: 0,
          },
        ),
      )
      .find((answer) => answer !== undefined);
  const close = (windowId: number) => {
    for (const listener of removed) listener(windowId);
  };
  return { background, windows: browser.windows, info, popupInfo, close };
}

const popup = () => ({ opened: vi.fn(), closed: vi.fn() });

function expectOpenedThenClosed(request: ReturnType<typeof popup>) {
  expect(request.opened).toHaveBeenCalledOnce();
  expect(request.closed).toHaveBeenCalledOnce();
  expect(request.opened.mock.invocationCallOrder[0]).toBeLessThan(
    request.closed.mock.invocationCallOrder[0],
  );
}

it("gives the verification popup the website, network, maker and wallet of its widget", async () => {
  const { background, info, popupInfo } = await verifyBackground();
  await background.openVerifyWidget(
    info("https://orange.test"),
    false,
    popup(),
  );
  await expect(popupInfo(1)).resolves.toEqual(info("https://orange.test"));
});

it("reports a verification popup as gone once, when the person closes it", async () => {
  const { background, info, close } = await verifyBackground();
  const request = popup();
  await background.openVerifyWidget(
    info("https://orange.test"),
    false,
    request,
  );
  expect(request.opened).toHaveBeenCalledOnce();
  close(5);
  expect(request.closed).not.toHaveBeenCalled();
  close(21);
  close(21);
  expect(request.closed).toHaveBeenCalledOnce();
});

it("reports a verification popup as gone when the next one replaces it", async () => {
  const { background, windows, info, popupInfo, close } =
    await verifyBackground();
  const first = popup();
  const second = popup();
  await background.openVerifyWidget(info("https://orange.test"), false, first);
  await background.openVerifyWidget(info("https://lemon.test"), false, second);
  expect(windows.remove).toHaveBeenCalledWith(21);
  expect(first.opened).toHaveBeenCalledOnce();
  expect(second.opened).toHaveBeenCalledOnce();
  expect(first.closed).toHaveBeenCalledOnce();
  expect(second.closed).not.toHaveBeenCalled();
  expect(popupInfo(1)).toBeUndefined();
  await expect(popupInfo(2)).resolves.toEqual(info("https://lemon.test"));
  close(21);
  expect(first.closed).toHaveBeenCalledOnce();
  expect(second.closed).not.toHaveBeenCalled();
  close(22);
  expect(second.closed).toHaveBeenCalledOnce();
});

const settle = () => new Promise((resolve) => setTimeout(resolve));

it("opens a second verification only after the first, and the second keeps the popup", async () => {
  const { background, windows, info, popupInfo, close } =
    await verifyBackground();
  let corner!: () => void;
  windows.getLastFocused.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        corner = () => resolve({ left: 0, top: 0, width: 1000 });
      }),
  );
  const first = popup();
  const second = popup();
  const a = background.openVerifyWidget(
    info("https://orange.test"),
    false,
    first,
  );
  const b = background.openVerifyWidget(
    info("https://lemon.test"),
    false,
    second,
  );
  await settle();
  expect(windows.create).not.toHaveBeenCalled();
  await expect(popupInfo(1)).resolves.toEqual(info("https://orange.test"));
  expect(popupInfo(2)).toBeUndefined();

  corner();
  await Promise.all([a, b]);
  expect(windows.create).toHaveBeenCalledTimes(2);
  expect(windows.remove.mock.calls).toEqual([[21]]);
  expect(first.closed).toHaveBeenCalledOnce();
  expect(second.closed).not.toHaveBeenCalled();
  expect(popupInfo(1)).toBeUndefined();
  await expect(popupInfo(2)).resolves.toEqual(info("https://lemon.test"));
  close(21);
  expect(first.closed).toHaveBeenCalledOnce();
  expect(second.closed).not.toHaveBeenCalled();
  close(22);
  expect(second.closed).toHaveBeenCalledOnce();
});

it("does not let a fast second verification overtake a slow first one", async () => {
  const { background, windows, info, popupInfo, close } =
    await verifyBackground();
  let opened!: () => void;
  windows.create.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        opened = () => resolve({ id: 31, width: 400 });
      }),
  );
  const first = popup();
  const second = popup();
  const a = background.openVerifyWidget(
    info("https://orange.test"),
    false,
    first,
  );
  const b = background.openVerifyWidget(
    info("https://lemon.test"),
    false,
    second,
  );
  await settle();
  expect(windows.create).toHaveBeenCalledOnce();

  opened();
  await Promise.all([a, b]);
  expect(windows.remove.mock.calls).toEqual([[31]]);
  expect(first.closed).toHaveBeenCalledOnce();
  await expect(popupInfo(2)).resolves.toEqual(info("https://lemon.test"));
  close(31);
  expect(second.closed).not.toHaveBeenCalled();
  close(21);
  expect(second.closed).toHaveBeenCalledOnce();
  expect(first.closed).toHaveBeenCalledOnce();
});

it("reports a verification popup as gone when the person closes it before it moves", async () => {
  const { background, windows, info, close } = await verifyBackground();
  windows.update.mockImplementationOnce(async (id: number) => {
    throw new Error(`Invalid window ID: ${id}`);
  });
  const request = popup();

  await background.openVerifyWidget(
    info("https://orange.test"),
    false,
    request,
  );
  expectOpenedThenClosed(request);
  close(21);
  expect(request.closed).toHaveBeenCalledOnce();

  windows.update.mockImplementationOnce(async (id: number) => {
    close(id);
    throw new Error(`Invalid window ID: ${id}`);
  });
  const again = popup();
  await background.openVerifyWidget(info("https://orange.test"), false, again);
  expectOpenedThenClosed(again);
});

it("reports other failures to open the verification popup, and the next open still works", async () => {
  const { background, windows, info, popupInfo } = await verifyBackground();
  windows.update.mockRejectedValueOnce(new Error("The screen is gone"));
  const request = popup();
  await expect(
    background.openVerifyWidget(info("https://orange.test"), false, request),
  ).rejects.toThrow("The screen is gone");
  expect(windows.remove.mock.calls).toEqual([[21]]);
  expectOpenedThenClosed(request);
  expect(popupInfo(1)).toBeUndefined();

  windows.create.mockRejectedValueOnce(new Error("No popups"));
  await expect(
    background.openVerifyWidget(info("https://lemon.test"), false, popup()),
  ).rejects.toThrow("No popups");
  expect(popupInfo(2)).toBeUndefined();

  await background.openVerifyWidget(info("https://lime.test"), false, popup());
  expect(windows.remove).toHaveBeenCalledOnce();
  await expect(popupInfo(3)).resolves.toEqual(info("https://lime.test"));
});

it("closes and reports a verification popup that Firefox opened without a width", async () => {
  const { background, windows, info, popupInfo } = await verifyBackground();
  windows.create.mockResolvedValueOnce({ id: 21, width: undefined });
  const request = popup();
  await expect(
    background.openVerifyWidget(info("https://orange.test"), false, request),
  ).rejects.toThrow("without a width");
  expect(windows.update).not.toHaveBeenCalled();
  expect(windows.remove.mock.calls).toEqual([[21]]);
  expectOpenedThenClosed(request);
  expect(popupInfo(1)).toBeUndefined();
});

it("keeps a verification popup that Firefox did not remove, and removes it at the next open", async () => {
  const { background, windows, info, popupInfo, close } =
    await verifyBackground();
  const first = popup();
  await background.openVerifyWidget(info("https://orange.test"), false, first);
  windows.remove.mockRejectedValueOnce(new Error("Busy"));
  const refused = popup();
  await expect(
    background.openVerifyWidget(info("https://lemon.test"), false, refused),
  ).rejects.toThrow("Busy");
  expect(refused.opened).not.toHaveBeenCalled();
  expect(windows.create).toHaveBeenCalledOnce();
  expect(first.closed).not.toHaveBeenCalled();
  await expect(popupInfo(1)).resolves.toEqual(info("https://orange.test"));

  const second = popup();
  await background.openVerifyWidget(info("https://lime.test"), false, second);
  expect(windows.remove.mock.calls).toEqual([[21], [21]]);
  expect(first.closed).toHaveBeenCalledOnce();
  expect(popupInfo(1)).toBeUndefined();
  await expect(popupInfo(2)).resolves.toEqual(info("https://lime.test"));
  close(21);
  expect(first.closed).toHaveBeenCalledOnce();
  expect(second.closed).not.toHaveBeenCalled();
});

it("keeps a popup that did not open right when Firefox does not remove it either", async () => {
  const { background, windows, info, popupInfo } = await verifyBackground();
  windows.update.mockRejectedValueOnce(new Error("The screen is gone"));
  windows.remove.mockRejectedValueOnce(new Error("Busy"));
  const request = popup();
  await expect(
    background.openVerifyWidget(info("https://orange.test"), false, request),
  ).rejects.toThrow("did not open right and stays open");
  expect(request.opened).toHaveBeenCalledOnce();
  expect(request.closed).not.toHaveBeenCalled();
  await expect(popupInfo(1)).resolves.toEqual(info("https://orange.test"));

  await background.openVerifyWidget(info("https://lime.test"), false, popup());
  expect(windows.remove.mock.calls).toEqual([[21], [21]]);
  expect(windows.create).toHaveBeenCalledTimes(2);
  expectOpenedThenClosed(request);
});

it("reports a verification popup as gone when Firefox reports its removal before its id", async () => {
  const { background, windows, info, close } = await verifyBackground();
  windows.create.mockImplementationOnce(async () => {
    close(21);
    return { id: 21, width: 400 };
  });
  windows.update.mockImplementationOnce(async (id: number) => {
    throw new Error(`Invalid window ID: ${id}`);
  });
  const request = popup();
  await background.openVerifyWidget(
    info("https://orange.test"),
    false,
    request,
  );
  expectOpenedThenClosed(request);

  await background.openVerifyWidget(info("https://lime.test"), false, popup());
  expect(windows.remove).not.toHaveBeenCalled();
  expect(request.closed).toHaveBeenCalledOnce();
});
