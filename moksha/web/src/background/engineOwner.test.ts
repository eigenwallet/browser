import { SwapDriverKind, SwapDriverPhase, type Command, type CommandRequest } from "gui-shared/models";
import type {
  ExtensionMessage,
  ExtensionPort,
} from "@/shared/lib/extensionApi";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/extension/platform/extensionRole", () => ({
  extensionRole: "owner",
  isWidget: false,
}));
vi.mock("@/engine-client/engineCrashes", () => ({
  createCrashStore: () => ({ record: vi.fn(), clear: vi.fn() }),
}));

vi.hoisted(() => Object.assign(globalThis, { location: { reload() {} } }));

class FakeWorker extends EventTarget {
  static created: FakeWorker[] = [];
  postMessage = vi.fn<(request: CommandRequest) => void>();
  terminate = vi.fn();
  onmessage = ({ data }: { data: string }) =>
    this.dispatchEvent(new MessageEvent("message", { data }));
  onerror = ({ message }: { message: string }) =>
    this.dispatchEvent(Object.assign(new Event("error"), { message }));
  constructor() {
    super();
    FakeWorker.created.push(this);
  }
}

const { storageData, storage } = vi.hoisted(() => {
  const storageData: Record<string, string> = {};
  const storage = {
    getItem: (key: string) => storageData[key] ?? null,
    setItem: (key: string, value: string) => {
      storageData[key] = value;
    },
    removeItem: (key: string) => {
      delete storageData[key];
    },
  };
  return { storageData, storage };
});
vi.mock("@/extension/platform/extensionSettingsStorage", () => ({
  loadExtensionSettingsStorage: async () => ({
    getItem: async (key: string) => storage.getItem(key),
    setItem: async (key: string, value: string) => storage.setItem(key, value),
    removeItem: async (key: string) => storage.removeItem(key),
  }),
}));

const sessionData: Record<string, unknown> = {};

function persisted(fields: Record<string, unknown>) {
  for (const key of Object.keys(storageData)) delete storageData[key];
  storageData["persist:moksha-settings-v1"] = JSON.stringify({
    ...Object.fromEntries(
      Object.entries(fields).map(([key, value]) => [
        key,
        JSON.stringify(value),
      ]),
    ),
    _persist: JSON.stringify({ version: -1, rehydrated: true }),
  });
}

beforeEach(() => {
  FakeWorker.created = [];
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal("document", {
    baseURI: "moz-extension://wallet/background.html",
    querySelector: () => null,
    head: { appendChild: () => undefined, insertBefore: () => undefined },
    createElement: () => ({
      setAttribute: () => undefined,
      appendChild: () => undefined,
      style: {},
    }),
  });
  for (const key of Object.keys(sessionData)) delete sessionData[key];
  const pageSession = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => pageSession.get(key) ?? null,
    setItem: (key: string, value: string) => pageSession.set(key, value),
  });
  vi.stubGlobal("browser", {
    storage: {
      local: { get: vi.fn(async () => ({})), set: vi.fn(), remove: vi.fn() },
      session: {
        get: async (key: string) =>
          key in sessionData ? { [key]: sessionData[key] } : {},
        set: async (values: Record<string, unknown>) => {
          Object.assign(sessionData, values);
        },
        remove: async (key: string) => {
          delete sessionData[key];
        },
      },
    },
    runtime: {
      id: "moksha",
      getURL: (path: string) => `moz-extension://wallet/${path}`,
      getManifest: () => ({ permissions: [] }),
      onConnect: { addListener: vi.fn() },
      onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    tabs: {},
  });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(async () => {
  await (await import("@/state/store")).persistor?.flush();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function ownerEngine() {
  return {
    ...(await import("@/engine-client/engine")),
    ...(await import("./engineOwner")),
  };
}

async function startOwner() {
  vi.resetModules();
  const engine = await ownerEngine();
  const { store } = await import("@/state/store");
  const focusWallet = vi.fn(async () => undefined);
  const focusSwaps = vi.fn(async () => undefined);
  const hosts = await engine.startEngineOwner({
    focusWallet,
    focusSwaps,
    focusPrompt: focusWallet,
    verifyWidget: vi.fn(async () => {}),
  });
  const worker = FakeWorker.created.at(-1)!;
  const emit = (message: object) =>
    worker.onmessage!(
      new MessageEvent("message", { data: JSON.stringify(message) }),
    );
  const sent = () => worker.postMessage.mock.calls.map(([request]) => request);
  const complete = (cmd: string) => {
    const request = sent().find((candidate) => candidate.command.cmd === cmd)!;
    emit({
      channelName: "CommandDone",
      event: { request_id: request.request_id, command: cmd },
    });
  };
  return {
    store,
    emit,
    sent,
    complete,
    focusWallet,
    focusSwaps,
    hosts,
    worker,
  };
}

async function settingsHydrated() {
  const { persistor } = await import("@/state/store");
  await vi.waitFor(() => expect(persistor?.getState().bootstrapped).toBe(true));
}

async function startReopen(activeWallet: string | null) {
  persisted({ activeWallet });
  const owner = await startOwner();
  await vi.waitFor(() => expect(owner.sent()).toEqual([]));
  owner.emit({ engineLoad: { phase: "ready" } });
  await vi.waitFor(() =>
    expect(owner.sent().map((request) => request.command.cmd)).toContain(
      "setup_wallet",
    ),
  );
  owner.complete("setup_wallet");
  return owner;
}

const setupCommand = (sent: () => CommandRequest[]) =>
  sent().find((request) => request.command.cmd === "setup_wallet")!.command;

it.each(["fingerprint-b", null])(
  "asks the engine to open exactly the selected wallet (%s) when the browser starts",
  async (activeWallet) => {
    const { sent, emit, store } = await startReopen(activeWallet);
    const { args } = setupCommand(sent) as {
      args: { remembered_wallet?: string };
    };
    expect("remembered_wallet" in args).toBe(activeWallet !== null);
    expect(args.remembered_wallet).toBe(activeWallet ?? undefined);
    emit({
      channelName: "WalletReady",
      event: {
        fingerprint: "fingerprint-b",
        address: "tb1q",
        network: "testnet",
        peer_id: "peer",
      },
    });
    await vi.waitFor(() =>
      expect(store.getState().wallet.wallet?.fingerprint).toBe("fingerprint-b"),
    );
    expect(sent().map((request) => request.command.cmd)).not.toContain(
      "resolve_setup",
    );
    expect(FakeWorker.created).toHaveLength(1);
  },
);

it("explains a missing last wallet at the engine's chooser and answers nothing", async () => {
  const { store, emit, sent } = await startReopen("forgotten");
  emit({
    channelName: "WalletSetup",
    event: {
      request_id: "choose-1",
      answered: false,
      step: {
        type: "ChooseSeed",
        content: { wallets: [{ id: "fingerprint-a", created_at_ms: 1 }] },
      },
    },
  });
  await vi.waitFor(() =>
    expect(store.getState().wallet.walletSetupError).toContain(
      "no longer stored",
    ),
  );
  expect(store.getState().browserSettings.activeWallet).toBeNull();
  expect(store.getState().wallet.walletSetup?.request_id).toBe("choose-1");
  expect(sent().map((request) => request.command.cmd)).not.toContain(
    "resolve_setup",
  );
});

it("leaves any other startup question to the person", async () => {
  const { store, emit, sent } = await startReopen("fingerprint-b");
  emit({
    channelName: "WalletSetup",
    event: {
      request_id: "details-1",
      answered: false,
      step: {
        type: "SeedDetails",
        content: {
          route: "existing",
          error: { type: "InvalidSeedPhrase", content: { message: "bad" } },
          wallets: [{ id: "fingerprint-b", created_at_ms: 1 }],
        },
      },
    },
  });
  await vi.waitFor(() =>
    expect(store.getState().wallet.walletSetup?.request_id).toBe("details-1"),
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(store.getState().browserSettings.activeWallet).toBe("fingerprint-b");
  expect(store.getState().wallet.walletSetupError).toBeNull();
  expect(sent().map((request) => request.command.cmd)).not.toContain(
    "resolve_setup",
  );
});

async function connectWalletTab(owner: Awaited<ReturnType<typeof startOwner>>) {
  const { WALLET_UI_PORT } = await import("@/extension/platform/walletTab");
  const received: unknown[] = [];
  let toOwner!: (message: unknown) => void;
  owner.hosts.walletUi.serve({
    name: WALLET_UI_PORT,
    sender: {
      id: "moksha",
      url: "moz-extension://wallet/index.html#wallet",
      tab: { id: 4 },
      frameId: 0,
    },
    postMessage: (message) => received.push(message),
    disconnect: vi.fn(),
    onMessage: {
      addListener: (listener) => {
        toOwner = listener as (message: unknown) => void;
      },
    },
    onDisconnect: { addListener: vi.fn() },
  });

  return { toOwner, received };
}

it("never substitutes a generic resume for a retry wake", async () => {
  const owner = await startReopen("fingerprint-b");
  const engine = await ownerEngine();
  const swapId = crypto.randomUUID();
  const retryId = crypto.randomUUID();
  const before = owner.sent().length;
  await expect(engine.wakeRetry(swapId, undefined)).rejects.toThrow(
    "unavailable",
  );
  expect(owner.sent()).toHaveLength(before);
  const wake = engine.wakeRetry(swapId, retryId);
  expect(
    owner
      .sent()
      .slice(before)
      .map(({ command }) => command),
  ).toEqual([
    { cmd: "wake_retry", args: { swap_id: swapId, retry_id: retryId } },
  ]);
  owner.complete("wake_retry");
  await wake;
});

it("checks the run shown by a delayed wallet tab before suspending", async () => {
  const owner = await startReopen("fingerprint-b");
  const { toOwner, received } = await connectWalletTab(owner);
  const swap_id = "same-swap";
  const kind = SwapDriverKind.Resume;
  let run_id: string | undefined;
  const step = (
    type: "Started" | "WaitingRetry" | "Cancelled" | "Stopping",
  ) => {
    if (type === "Started") run_id = crypto.randomUUID();
    owner.emit({
      channelName: "SwapDriverTransition",
      event: { swap_id, kind, run_id, transition: { type } },
    });
  };
  const run = () => owner.store.getState().swaps.drivers[swap_id].runId!;
  const cancellations = () =>
    owner.sent().filter(({ command }) => command.cmd === "cancel_swap");
  const suspend = (id: number, runId: string | null) =>
    toOwner({
      type: "call",
      id,
      name: "suspendSwap",
      args: [swap_id, true, runId],
    });

  step("Started");
  const previous = run();
  step("Cancelled");
  step("Started");
  const current = run();
  expect(current).toBeTruthy();
  expect(current).toBe(run_id);
  expect(current).not.toBe(previous);
  suspend(1, previous);
  suspend(2, null);
  step("WaitingRetry");
  suspend(3, current);
  step("Stopping");
  suspend(4, current);
  step("Cancelled");
  suspend(5, current);
  await vi.waitFor(() => {
    for (const id of [1, 2, 4, 5])
      expect(received).toContainEqual(
        expect.objectContaining({
          type: "error",
          id,
          error: expect.stringContaining("no longer running"),
        }),
      );
  });
  expect(cancellations().map(({ command }) => command)).toEqual([
    {
      cmd: "cancel_swap",
      args: { swap_id, run_id: current, disable_auto_resume: true, setup: false },
    },
  ]);
  owner.complete("cancel_swap");
  await vi.waitFor(() =>
    expect(received).toContainEqual({
      type: "result",
      id: 3,
      value: undefined,
    }),
  );
});

it("rejects a stale snapshot and sends the current registration to the worker", async () => {
  const owner = await startReopen("fingerprint-b");
  const { toOwner, received } = await connectWalletTab(owner);
  const swap_id = "snapshot-only";
  const snapshot = (run_id: string) =>
    owner.emit({
      channelName: "SwapDrivers",
      event: [
        {
          swap_id,
          run_id,
          kind: SwapDriverKind.Resume,
          phase: SwapDriverPhase.Running,
        },
      ],
    });
  const first = crypto.randomUUID();
  const next = crypto.randomUUID();
  snapshot(first);
  snapshot(next);
  toOwner({
    type: "call",
    id: 1,
    name: "suspendSwap",
    args: [swap_id, false, first],
  });
  toOwner({
    type: "call",
    id: 2,
    name: "suspendSwap",
    args: [swap_id, false, next],
  });
  expect(
    owner
      .sent()
      .filter(({ command }) => command.cmd === "cancel_swap")
      .map(({ command }) => command),
  ).toEqual([
    {
      cmd: "cancel_swap",
      args: { swap_id, run_id: next, disable_auto_resume: false, setup: false },
    },
  ]);
  owner.complete("cancel_swap");
  await vi.waitFor(() => {
    expect(received).toContainEqual(
      expect.objectContaining({ type: "error", id: 1 }),
    );
    expect(received).toContainEqual({
      type: "result",
      id: 2,
      value: undefined,
    });
  });
});

it("can suspend a live driver first seen in a snapshot", async () => {
  const owner = await startReopen("fingerprint-b");
  const { toOwner, received } = await connectWalletTab(owner);
  const swap_id = "snapshot";
  owner.emit({
    channelName: "SwapDrivers",
    event: [
      { swap_id, kind: SwapDriverKind.Resume, phase: SwapDriverPhase.Running },
    ],
  });
  toOwner({
    type: "call",
    id: 1,
    name: "suspendSwap",
    args: [swap_id, false, null],
  });
  expect(owner.sent().map(({ command }) => command)).toContainEqual({
    cmd: "cancel_swap",
    args: { swap_id, disable_auto_resume: false, setup: false },
  });
  owner.complete("cancel_swap");
  await vi.waitFor(() =>
    expect(received).toContainEqual({
      type: "result",
      id: 1,
      value: undefined,
    }),
  );
});

it("retries with current settings even if the wallet tab missed an update", async () => {
  const owner = await startReopen("fingerprint-b");
  const { toOwner, received } = await connectWalletTab(owner);
  owner.emit({
    channelName: "WalletOperationFinished",
    event: {
      operation: "setup",
      outcome: { type: "Failed", content: { error: "Opening failed" } },
    },
  });
  owner.worker.postMessage.mockClear();
  const { setOnChainBackup, setEsploraUrl } = await import(
    "@/state/browserSettingsSlice"
  );
  const backup = !owner.store.getState().browserSettings.onChainBackup;
  owner.store.dispatch(setOnChainBackup(backup));
  owner.store.dispatch(setEsploraUrl("https://updated.example"));

  toOwner({ type: "call", id: 1, name: "retryWalletSetup", args: [] });
  await vi.waitFor(() =>
    expect(owner.sent().map(({ command }) => command.cmd)).toContain(
      "setup_wallet",
    ),
  );
  const retry = setupCommand(owner.sent);
  if (retry.cmd !== "setup_wallet") throw new Error("Expected wallet setup");
  expect(retry.args).toMatchObject({
    enable_apollo: backup,
    esplora_urls: ["https://updated.example"],
  });
  expect(retry.args).not.toHaveProperty("remembered_wallet");
  expect(owner.store.getState().browserSettings.setupSent).toMatchObject({
    onChainBackup: backup,
    esploraUrl: "https://updated.example",
  });
  owner.complete("setup_wallet");
  await vi.waitFor(() =>
    expect(received).toContainEqual({ type: "result", id: 1, value: undefined }),
  );
});

const setupFailed = {
  channelName: "WalletOperationFinished",
  event: {
    operation: "setup",
    outcome: { type: "Failed", content: { error: "Storage was too slow" } },
  },
};
const chooseSeed = {
  channelName: "WalletSetup",
  event: {
    request_id: "choose-1",
    answered: false,
    step: {
      type: "ChooseSeed",
      content: { wallets: [{ id: "fingerprint-b", created_at_ms: 1 }] },
    },
  },
};

it("opens the wallet again by itself until the user has a question to answer", async () => {
  const { store, emit, sent } = await startReopen("fingerprint-b");
  const setups = () =>
    sent().filter(({ command }) => command.cmd === "setup_wallet");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    emit(setupFailed);
    await vi.advanceTimersByTimeAsync(4_900);
    expect(setups()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(setups()).toHaveLength(2);
    expect(setups()[1].command).toEqual(setups()[0].command);

    emit({
      channelName: "WalletOperationStarted",
      event: { operation: "setup" },
    });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(setups()).toHaveLength(2);

    emit(chooseSeed);
    emit(setupFailed);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(setups()).toHaveLength(2);
    expect(store.getState().wallet.walletSetupError).not.toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("does not call a saved wallet missing after the user retries", async () => {
  const owner = await startReopen("fingerprint-b");
  const { toOwner } = await connectWalletTab(owner);
  owner.emit(setupFailed);
  toOwner({ type: "call", id: 1, name: "retryWalletSetup", args: [] });
  await vi.waitFor(() =>
    expect(
      owner.sent().filter(({ command }) => command.cmd === "setup_wallet"),
    ).toHaveLength(2),
  );
  owner.emit(chooseSeed);
  await vi.waitFor(() =>
    expect(owner.store.getState().wallet.walletSetup).not.toBeNull(),
  );
  expect(owner.store.getState().wallet.walletSetupError).toBeNull();
  expect(owner.store.getState().browserSettings.activeWallet).toBe(
    "fingerprint-b",
  );
});

it("rejects a stale retry after the owner confirms wallet data loss", async () => {
  const owner = await startReopen(null);
  const { toOwner, received } = await connectWalletTab(owner);
  const { walletStoreLost } = await import("@/state/walletSlice");
  owner.store.dispatch(walletStoreLost());
  owner.worker.postMessage.mockClear();

  toOwner({ type: "call", id: 1, name: "retryWalletSetup", args: [] });
  await vi.waitFor(() =>
    expect(received).toContainEqual({
      type: "error",
      id: 1,
      name: "Error",
      error: "Cannot retry setup after wallet data loss",
    }),
  );
  expect(owner.sent().map(({ command }) => command.cmd)).not.toContain(
    "setup_wallet",
  );
});

it("reads the setup seed of the step that a wallet tab names", async () => {
  persisted({});
  const owner = await startOwner();
  owner.emit({ engineLoad: { phase: "ready" } });
  const { toOwner, received } = await connectWalletTab(owner);
  toOwner({
    type: "call",
    id: 1,
    name: "getSetupSeed",
    args: ["setup-request"],
  });
  await vi.waitFor(() =>
    expect(owner.sent().map((request) => request.command.cmd)).toContain(
      "get_setup_seed",
    ),
  );
  const { command } = owner
    .sent()
    .find((request) => request.command.cmd === "get_setup_seed")!;
  if (command.cmd !== "get_setup_seed")
    throw new Error("get_setup_seed was not posted");
  expect(command.args.request_id).toBe("setup-request");
  owner.emit({
    channelName: "SeedPhrase",
    event: { query_id: command.args.query_id, seed: "twelve words" },
  });
  owner.complete("get_setup_seed");
  await vi.waitFor(() =>
    expect(received).toContainEqual({
      type: "result",
      id: 1,
      value: "twelve words",
    }),
  );
});

it("brings the popup window forward for a wallet tab while a website's start waits", async () => {
  persisted({});
  vi.resetModules();
  const engine = await ownerEngine();
  const { store } = await import("@/state/store");
  const { websiteStartChanged } = await import("@/state/websitesSlice");
  const { WALLET_UI_PORT } = await import("@/extension/platform/walletTab");
  const focusWallet = vi.fn(async () => undefined);
  const focusPrompt = vi.fn(async () => undefined);
  const hosts = await engine.startEngineOwner({
    focusWallet,
    focusSwaps: focusWallet,
    focusPrompt,
    verifyWidget: vi.fn(async () => {}),
  });
  const received: unknown[] = [];
  let toOwner!: (message: unknown) => void;
  hosts.walletUi.serve({
    name: WALLET_UI_PORT,
    sender: {
      id: "moksha",
      url: "moz-extension://wallet/index.html",
      tab: { id: 4 },
      frameId: 0,
    },
    postMessage: (message) => received.push(message),
    disconnect: vi.fn(),
    onMessage: {
      addListener: (listener) => {
        toOwner = listener as (message: unknown) => void;
      },
    },
    onDisconnect: { addListener: vi.fn() },
  });

  store.dispatch(
    websiteStartChanged({
      id: "start",
      origin: "https://swap.example",
      privateWindow: false,
      maker: { label: "Site maker", peerId: "12D3KooWSiteMaker" },
      enteredSats: 1_000,
      step: "details",
    }),
  );
  toOwner({ type: "call", id: 1, name: "openWallet", args: [] });
  await vi.waitFor(() =>
    expect(received).toContainEqual({ type: "result", id: 1 }),
  );
  expect(focusPrompt).toHaveBeenCalledOnce();

  store.dispatch(websiteStartChanged(null));
  toOwner({ type: "call", id: 2, name: "openWallet", args: [] });
  await vi.waitFor(() =>
    expect(received).toContainEqual({ type: "result", id: 2 }),
  );
  expect(focusPrompt).toHaveBeenCalledOnce();
  expect(focusWallet).toHaveBeenCalled();
});

it("ends a held website start when the engine stops, and its closed window opens no new one", async () => {
  persisted({});
  const owner = await startOwner();
  const engine = await ownerEngine();
  const { awaitWebsiteStart } =
    await import("@/extension/website-control/websiteStart");
  const { store } = await import("@/state/store");
  const { websiteStartChanged } = await import("@/state/websitesSlice");
  const websiteStartSnapshot = () => store.getState().websites.start;
  const { PRIVATE_ENGINE_ERROR, publicEngineError } =
    await import("@/state/extensionProtocol");
  owner.emit({ engineLoad: { phase: "ready" } });
  const removed: ((windowId: number) => void)[] = [];
  const windows = {
    create: vi.fn(async () => ({ id: 9, width: 600 })),
    get: vi.fn(async () => ({ focused: true })),
    getLastFocused: vi.fn(async () => ({ left: 0, top: 0, width: 1000 })),
    update: vi.fn(async () => ({})),
    remove: vi.fn(async () => {}),
    onRemoved: {
      addListener: (listener: (windowId: number) => void) =>
        removed.push(listener),
    },
  };
  const browser = (globalThis as unknown as { browser: object }).browser;
  vi.stubGlobal("browser", {
    ...browser,
    windows,
    tabs: {
      query: vi.fn(async () => []),
      onUpdated: { addListener: vi.fn() },
      onRemoved: { addListener: vi.fn() },
    },
    scripting: {
      executeScript: vi.fn(),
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
  });
  const background = await import("../../firefox/background");
  background.installBackground({
    standardOrigins: [],
    defaultOrigins: [],
    installOrigins: [],
    network: "testnet" as const,
    development: false,
    grantLoopback: false,
    widgets: new Promise(() => {}),
    reportFailure: async () => {},
  });
  background.setPromptQuestions({
    pending: engine.promptPending,
    waiting: engine.promptQuestionsWaiting,
    cancel: engine.cancelPromptQuestions,
  });
  const held = awaitWebsiteStart({
    origin: "https://swap.example",
    privateWindow: false,
    maker: { label: "Site maker", peerId: "12D3KooWSiteMaker" },
    enteredSats: 1_000,
    funded: () => false,
    checkAmount: () => {},
    addresses: () => "addresses",
    start: vi.fn(async () => {}),
    subscribe: () => () => {},
    signal: new AbortController().signal,
    focus: background.openPrompt,
    busy: () => false,
    refused: (message) => new Error(message),
    show: (start) => store.dispatch(websiteStartChanged(start)),
  });
  const told = held.catch((error: unknown) => error);
  await vi.waitFor(() => expect(windows.create).toHaveBeenCalledOnce());
  expect(websiteStartSnapshot()?.step).toBe("details");

  vi.spyOn(console, "error").mockImplementation(() => undefined);
  owner.emit({ engineDied: { reason: "panicked at secret detail" } });
  const error = await told;
  expect(String(error)).not.toContain("secret detail");
  expect(publicEngineError(String(error))).toBe(PRIVATE_ENGINE_ERROR);
  expect(websiteStartSnapshot()).toBeNull();
  expect(engine.promptQuestionsWaiting()).toEqual([]);

  for (const listener of removed) listener(9);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(windows.create).toHaveBeenCalledOnce();
});

it("counts a website's held start as a step for the popup window", async () => {
  const { promptPending } = await ownerEngine();
  const { store } = await import("@/state/store");
  const { websiteStartChanged } = await import("@/state/websitesSlice");

  expect(promptPending()).toBe(false);
  store.dispatch(
    websiteStartChanged({
      id: "start",
      origin: "https://swap.example",
      privateWindow: false,
      maker: { label: "Site maker", peerId: "12D3KooWSiteMaker" },
      enteredSats: 1_000,
      step: "deposit",
    }),
  );
  expect(promptPending()).toBe(true);
  store.dispatch(websiteStartChanged(null));
  expect(promptPending()).toBe(false);
});

const shown = new Set(["offer", "setup-swap"]);

async function offerAndSetupWaiting() {
  persisted({});
  const owner = await startOwner();
  const engine = await ownerEngine();
  owner.emit({ engineLoad: { phase: "ready" } });
  owner.emit({
    channelName: "SwapStart",
    event: {
      flow_id: "offer-flow",
      request_id: "offer",
      step: {
        type: "Approve",
        content: {
          details: {
            btc_lock_amount: 100_000,
            btc_network_fee: 1_000,
            xmr_receive_amount: 2_000_000_000_000,
            monero_receive_pool: [],
            swap_id: "offered-swap",
            btc_amnesty_amount: 0,
            has_full_refund_signature: true,
            cancel_timelock: 20,
            punish_timelock: 40,
          },
          context: {},
          expiration_ts: Math.floor(Date.now() / 1000) + 60,
          answer: null,
        },
      },
      answered: false,
    },
  });
  owner.emit({
    channelName: "SwapStart",
    event: {
      flow_id: "setup-flow",
      request_id: null,
      step: { type: "Starting", content: { swap_id: "setup-swap" } },
      answered: false,
    },
  });
  const answers = () =>
    owner
      .sent()
      .filter(({ command }) =>
        ["resolve_swap_start", "cancel_swap"].includes(command.cmd),
      );
  const completeAll = () => {
    for (const { request_id, command } of answers())
      owner.emit({
        channelName: "CommandDone",
        event: { request_id, command: command.cmd },
      });
  };
  return { engine, answers, completeAll, emit: owner.emit };
}

it("declines the offer and cancels the setup when the prompt window closes", async () => {
  const { engine, answers, completeAll } = await offerAndSetupWaiting();
  expect(engine.promptQuestionsWaiting()).toEqual(["offer", "setup-swap"]);

  const closing = engine.cancelPromptQuestions(shown);
  expect(engine.promptQuestionsWaiting()).toEqual([]);
  expect(answers().map(({ command }) => command)).toEqual([
    {
      cmd: "resolve_swap_start",
      args: {
        request_id: "offer",
        response: { type: "Approval", content: false },
      },
    },
    {
      cmd: "cancel_swap",
      args: { swap_id: "setup-swap", disable_auto_resume: true, setup: true },
    },
  ]);
  completeAll();
  await closing;
});

it("keeps an answer from the window as the only answer when the window then closes", async () => {
  const { engine, answers, completeAll } = await offerAndSetupWaiting();
  const accepted = engine.resolveApproval("offer", true);
  const cancelled = engine.cancelSetup("setup-swap");

  const closing = engine.cancelPromptQuestions(shown);
  expect(answers().map(({ command }) => command.cmd)).toEqual([
    "resolve_swap_start",
    "cancel_swap",
  ]);
  expect(answers()[0].command).toMatchObject({
    args: { response: { type: "Approval", content: true } },
  });
  completeAll();
  await Promise.all([accepted, cancelled, closing]);
});

it("keeps an acknowledged offer closed while the driver checks the answer", async () => {
  const { engine, answers, completeAll } = await offerAndSetupWaiting();
  const accepted = engine.resolveApproval("offer", true);
  completeAll();
  await accepted;

  expect(engine.promptQuestionsWaiting()).toEqual(["setup-swap"]);
  await expect(engine.resolveApproval("offer", false)).rejects.toThrow(
    "already being answered",
  );
  const closing = engine.cancelPromptQuestions(new Set(["offer"]));
  expect(answers()).toHaveLength(1);
  await closing;
});

it("still lets the user answer an offer after a failed command", async () => {
  const { engine, answers, emit } = await offerAndSetupWaiting();
  const decline = engine.resolveApproval("offer", false);
  const complete = (index: number, error: { message: string } | null) => {
    const { request_id, command } = answers()[index];
    emit({
      channelName: "CommandDone",
      event: { request_id, command: command.cmd, error },
    });
  };
  complete(0, { message: "busy" });
  await expect(decline).rejects.toThrow("busy");
  expect(engine.promptQuestionsWaiting()).toEqual(["offer", "setup-swap"]);

  const retry = engine.resolveApproval("offer", false);
  complete(1, null);
  await retry;
  expect(engine.promptQuestionsWaiting()).toEqual(["setup-swap"]);
});

it("leaves a step that the closed window did not show", async () => {
  const { engine, answers, completeAll } = await offerAndSetupWaiting();

  const closing = engine.cancelPromptQuestions(new Set(["offer"]));
  expect(answers().map(({ command }) => command.cmd)).toEqual([
    "resolve_swap_start",
  ]);
  expect(engine.promptQuestionsWaiting()).toEqual(["setup-swap"]);
  completeAll();
  await closing;
});

function sendFromWidget(
  hosts: Awaited<ReturnType<typeof startOwner>>["hosts"],
  origin: string,
  message: object,
) {
  let receive: ((message: ExtensionMessage) => void) | undefined;
  const port: ExtensionPort = {
    name: "moksha-widget",
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    onMessage: { addListener: (fn) => (receive = fn) },
    onDisconnect: { addListener: vi.fn() },
  };
  hosts.widgets.serve(port, {
    nonce: "a".repeat(32),
    origin,
    privateWindow: false,
    tabId: 7,
    network: "testnet",
    maker: {
      label: "Site maker",
      address:
        "/dns4/maker.test/tcp/443/wss/p2p/12D3KooWDtaNYVx22f9ZdqxMMDV9G2irvXocLpcnGTN4y84uQDSP",
    },
    captchaUrl: `${origin}/captcha.html`,
  });
  receive!(message as ExtensionMessage);
  return port;
}

function pressWidgetCancel(
  hosts: Awaited<ReturnType<typeof startOwner>>["hosts"],
  origin: string,
) {
  sendFromWidget(hosts, origin, { type: "cancel-setup" });
}

it("opens the swap card of a swap in the extension tab for the widget of its swap site", async () => {
  vi.mocked(browser.storage.local.get).mockResolvedValue({
    "moksha-swap-origins": { "site-swap": "https://swap.example" },
  });
  persisted({});
  const owner = await startOwner();
  owner.emit({ engineLoad: { phase: "ready" } });

  sendFromWidget(owner.hosts, "https://swap.example", {
    type: "open-swap",
    swap_id: "site-swap",
  });
  await vi.waitFor(() => expect(owner.focusSwaps).toHaveBeenCalledOnce());
  expect(owner.store.getState().swapCards.expandedCards).toEqual({
    "site-swap": true,
  });
});

it("ends only the waiting steps of its own website for a widget's Cancel", async () => {
  const site = "https://swap.example";
  vi.mocked(browser.storage.local.get).mockResolvedValue({
    "moksha-swap-origins": {
      "offered-swap": site,
      "setup-swap": site,
      "running-swap": site,
      "accepted-swap": site,
      "other-swap": "https://other.example",
    },
  });
  persisted({});
  const owner = await startOwner();
  owner.emit({ engineLoad: { phase: "ready" } });
  const swapStart = (
    flow_id: string,
    request_id: string | null,
    step: object,
  ) =>
    owner.emit({
      channelName: "SwapStart",
      event: { flow_id, request_id, step, answered: false },
    });
  const approve = (swap_id: string, answer: boolean | null) => ({
    type: "Approve",
    content: {
      details: {
        btc_lock_amount: 100_000,
        btc_network_fee: 1_000,
        xmr_receive_amount: 2_000_000_000_000,
        monero_receive_pool: [],
        swap_id,
        btc_amnesty_amount: 0,
        has_full_refund_signature: true,
        cancel_timelock: 20,
        punish_timelock: 40,
      },
      context: {},
      expiration_ts: Math.floor(Date.now() / 1000) + 60,
      answer,
    },
  });
  swapStart("offer-flow", "offer", approve("offered-swap", null));
  swapStart("accepted-flow", "accepted", approve("accepted-swap", true));
  swapStart("other-flow", "other-offer", approve("other-swap", null));
  swapStart("setup-flow", null, {
    type: "Starting",
    content: { swap_id: "setup-swap" },
  });
  swapStart("running-flow", null, {
    type: "Run",
    content: { swap_id: "running-swap" },
  });
  const answers = () =>
    owner
      .sent()
      .filter(({ command }) =>
        ["resolve_swap_start", "cancel_swap"].includes(command.cmd),
      );

  pressWidgetCancel(owner.hosts, site);

  await vi.waitFor(() =>
    expect(answers().map(({ command }) => command)).toEqual([
      {
        cmd: "resolve_swap_start",
        args: {
          request_id: "offer",
          response: { type: "Approval", content: false },
        },
      },
      {
        cmd: "cancel_swap",
        args: { swap_id: "setup-swap", disable_auto_resume: true, setup: true },
      },
    ]),
  );
});

it("keeps only live approvals and never announces an answered start", async () => {
  persisted({});
  const { store, emit, focusWallet } = await startOwner();
  const approvals = () => store.getState().rpc.state.approvalRequests;
  const expiration_ts = Date.now() / 1000 + 120;
  const lock = (request_id: string, answer: boolean | null) =>
    emit({
      channelName: "LockBitcoinApproval",
      event: {
        request_id,
        details: { swap_id: request_id },
        expiration_ts,
        answer,
      },
    });
  lock("other", null);
  const other = approvals().other;
  lock("lock", null);
  lock("lock", false);
  expect(Object.keys(approvals())).toEqual(["other"]);
  expect(approvals().other).toBe(other);
  emit({
    channelName: "SwapStart",
    event: {
      flow_id: "flow",
      request_id: "start",
      answered: true,
      step: {
        type: "Approve",
        content: { details: { swap_id: "swap" }, expiration_ts, answer: true },
      },
    },
  });
  lock("other", true);
  expect(approvals()).toEqual({});
  expect(focusWallet).toHaveBeenCalledTimes(2);
});

it("brings up a wallet tab once for each new question after the tab was closed", async () => {
  persisted({});
  const { emit, focusWallet } = await startOwner();
  const approval = {
    request_id: "lock-1",
    details: {},
    expiration_ts: Date.now() / 1000 + 120,
    answer: null,
  };
  emit({ channelName: "LockBitcoinApproval", event: approval });
  emit({ channelName: "LockBitcoinApproval", event: approval });
  await vi.waitFor(() => expect(focusWallet).toHaveBeenCalledOnce());
  emit({
    channelName: "LockBitcoinApproval",
    event: { ...approval, answer: true },
  });
  emit({
    channelName: "CaptchaChallenge",
    event: {
      request_id: "captcha-1",
      site_key: "key",
      timeout_secs: 60,
      required: true,
    },
  });
  await vi.waitFor(() => expect(focusWallet).toHaveBeenCalledTimes(2));
  emit({
    channelName: "LockBitcoinApproval",
    event: { ...approval, request_id: "lock-2" },
  });
  await vi.waitFor(() => expect(focusWallet).toHaveBeenCalledTimes(3));
});

it("announces a question one more time after its window did not open", async () => {
  persisted({});
  const { emit, focusWallet } = await startOwner();
  focusWallet.mockRejectedValueOnce(new Error("no window"));
  focusWallet.mockRejectedValueOnce(new Error("no window"));
  const approval = {
    request_id: "lock-1",
    details: {},
    expiration_ts: Date.now() / 1000 + 120,
    answer: null,
  };
  const again = () =>
    emit({ channelName: "LockBitcoinApproval", event: approval });
  again();
  await vi.waitFor(() => expect(focusWallet).toHaveBeenCalledOnce());
  await focusWallet.mock.results[0].value.catch(() => undefined);
  again();
  expect(focusWallet).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(focusWallet).toHaveBeenCalledTimes(2), {
    timeout: 3_000,
  });
  await focusWallet.mock.results[1].value.catch(() => undefined);
  again();
  await new Promise((resolve) => setTimeout(resolve, 1_200));
  again();
  expect(focusWallet).toHaveBeenCalledTimes(2);
});

it("does not announce again a question whose answer is on its way", async () => {
  persisted({});
  const { emit, focusWallet, sent } = await startOwner();
  const engine = await ownerEngine();
  focusWallet.mockRejectedValueOnce(new Error("no window"));
  emit({
    channelName: "LockBitcoinApproval",
    event: {
      request_id: "lock-1",
      details: {},
      expiration_ts: Date.now() / 1000 + 120,
      answer: null,
    },
  });
  await vi.waitFor(() => expect(focusWallet).toHaveBeenCalledOnce());
  void engine.resolveApproval("lock-1", true).catch(() => undefined);
  await vi.waitFor(() =>
    expect(sent().map(({ command }) => command.cmd)).toContain(
      "resolve_approval",
    ),
  );
  await new Promise((resolve) => setTimeout(resolve, 1_200));
  expect(focusWallet).toHaveBeenCalledOnce();
});

it("brings up a wallet tab for a CAPTCHA only when no other method still runs", async () => {
  persisted({});
  const { emit, focusWallet } = await startOwner();
  const challenge = {
    request_id: "captcha-parallel",
    site_key: "key",
    timeout_secs: 60,
    required: true,
    other_methods_running: true,
  };
  emit({ channelName: "CaptchaChallenge", event: challenge });
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(focusWallet).not.toHaveBeenCalled();
  emit({
    channelName: "CaptchaChallenge",
    event: { ...challenge, other_methods_running: false },
  });
  await vi.waitFor(() => expect(focusWallet).toHaveBeenCalledOnce());
  emit({ channelName: "CaptchaChallenge", event: challenge });
  emit({
    channelName: "CaptchaChallenge",
    event: { ...challenge, other_methods_running: false },
  });
  expect(focusWallet).toHaveBeenCalledOnce();

  emit({
    channelName: "CaptchaFinished",
    event: {
      request_id: challenge.request_id,
      resolution: { type: "Cancelled" },
    },
  });
  emit({
    channelName: "CaptchaChallenge",
    event: { ...challenge, other_methods_running: false },
  });
  expect(focusWallet).toHaveBeenCalledTimes(2);
});

it("leaves a CAPTCHA to connected websites and surfaces it when the last one closes", async () => {
  persisted({});
  const { emit, focusWallet } = await startOwner();
  const { store } = await import("@/state/store");
  const { connectedWebsitesChanged } = await import("@/state/websitesSlice");
  const site = (privateWindow: boolean) => ({
    origin: "https://orange.test",
    privateWindow,
    makers: [{ label: "Maker", peerId: "12D3KooWMaker" }],
  });
  store.dispatch(connectedWebsitesChanged([site(false), site(true)]));
  emit({
    channelName: "CaptchaChallenge",
    event: {
      request_id: "captcha-site",
      site_key: "key",
      timeout_secs: 60,
      required: true,
    },
  });
  store.dispatch(connectedWebsitesChanged([site(true)]));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(focusWallet).not.toHaveBeenCalled();
  store.dispatch(connectedWebsitesChanged([]));
  await vi.waitFor(() => expect(focusWallet).toHaveBeenCalledOnce());
  store.dispatch(connectedWebsitesChanged([site(false)]));
  store.dispatch(connectedWebsitesChanged([]));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(focusWallet).toHaveBeenCalledOnce();
});

const walletReady = {
  channelName: "WalletReady",
  event: {
    fingerprint: "fingerprint-b",
    address: "tb1q",
    network: "testnet",
    peer_id: "peer",
  },
};

it("restarts a stuck engine with running swaps and resumes them on the next start", async () => {
  persisted({ activeWallet: "fingerprint-b" });
  const reload = vi.fn();
  vi.stubGlobal("location", { reload });
  const { emit, store, sent, worker } = await startOwner();
  const engine = await ownerEngine();
  await settingsHydrated();
  emit(walletReady);
  await vi.waitFor(() =>
    expect(store.getState().engineQueries.autoResume.type).toBe("pending"),
  );
  emit({
    channelName: "SwapDrivers",
    event: [{ swap_id: "swap", kind: "Resume", phase: "Running" }],
  });
  emit({
    channelName: "SwapStart",
    event: {
      flow_id: "flow",
      step: { type: "Starting", content: { swap_id: "new-swap" } },
      answered: false,
    },
  });
  expect(Object.keys(store.getState().swaps.startFlows)).toEqual(["flow"]);
  void engine
    .sendCommand({
      cmd: "resume_swap",
      args: { swap_id: "swap", monero_nodes: [] },
    })
    .catch(() => undefined);
  const before = sent().length;

  await engine.reloadEngine();

  expect(sent()).toHaveLength(before);
  expect(worker.terminate).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  expect(worker.terminate.mock.invocationCallOrder[0]).toBeLessThan(
    reload.mock.invocationCallOrder[0],
  );
  await expect(
    engine.sendCommand({
      cmd: "resume_swap",
      args: { swap_id: "swap", monero_nodes: [] },
    }),
  ).rejects.toThrow("restarting");
  expect(store.getState().browserSettings.activeWallet).toBe("fingerprint-b");

  const next = await startOwner();
  next.emit({ engineLoad: { phase: "ready" } });
  await vi.waitFor(() =>
    expect(
      next.sent().find((r) => r.command.cmd === "setup_wallet")?.command,
    ).toMatchObject({ args: { remembered_wallet: "fingerprint-b" } }),
  );
  next.emit(walletReady);
  await vi.waitFor(() =>
    expect(next.sent().map((r) => r.command.cmd)).toContain("resume_all_swaps"),
  );
});

it("waits for preferences queued behind a browser reply after the worker stops", async () => {
  persisted({});
  const reload = vi.fn();
  vi.stubGlobal("location", { reload });
  const { worker, store } = await startOwner();
  const engine = await ownerEngine();
  await settingsHydrated();
  const { persistor } = await import("@/state/store");
  const { setPreferredSwapSite, setThemeFollowsSystem } = await import(
    "@/state/browserSettingsSlice"
  );
  const { loadExtensionSettingsStorage } = await vi.importActual<
    typeof import("@/extension/platform/extensionSettingsStorage")
  >("@/extension/platform/extensionSettingsStorage");
  const preferences = await loadExtensionSettingsStorage([]);
  let answer!: () => void;
  const reply = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const written: string[] = [];
  worker.terminate.mockImplementationOnce(() => {
    vi.spyOn(storage, "setItem").mockImplementation(preferences.setItem);
    const { local } = (globalThis as unknown as {
      browser: { storage: { local: { set: ReturnType<typeof vi.fn> } } };
    }).browser.storage;
    local.set.mockImplementation(async (values: Record<string, string>) => {
      const value = values["moksha:settings:persist:moksha-settings-v1"];
      if (!value) return;
      written.push(JSON.parse(value).themeFollowsSystem);
      if (written.length === 1) await reply;
    });
    store.dispatch(setPreferredSwapSite("https://site.test"));
    void persistor!.flush();
    store.dispatch(setThemeFollowsSystem(true));
  });

  vi.useFakeTimers();
  try {
    const restart = engine.reloadEngine();
    await vi.advanceTimersByTimeAsync(100);
    expect(written).toEqual(["false"]);
    expect(reload).not.toHaveBeenCalled();
    answer();
    await restart;
    await vi.advanceTimersByTimeAsync(1);
    expect(written).toEqual(["false", "true"]);
    expect(reload).toHaveBeenCalledOnce();
  } finally {
    answer();
    vi.useRealTimers();
  }
});

it.each(["failed", "stuck"])(
  "still reloads when a late settings write is %s",
  async (failure) => {
    persisted({});
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { worker, store } = await startOwner();
    const engine = await ownerEngine();
    await settingsHydrated();
    const { setThemeFollowsSystem } = await import("@/state/browserSettingsSlice");
    let answer!: () => void;
    const pending = new Promise<void>((resolve) => {
      answer = resolve;
    });
    worker.terminate.mockImplementationOnce(() => {
      vi.spyOn(storage, "setItem").mockImplementation(() => {
        if (failure === "failed") throw new Error("quota exceeded");
        return pending;
      });
      store.dispatch(setThemeFollowsSystem(true));
    });
    vi.useFakeTimers();
    try {
      const restart = engine.reloadEngine();
      await vi.advanceTimersByTimeAsync(9_000);
      if (failure === "stuck") expect(reload).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_001);
      expect(reload).toHaveBeenCalledOnce();
      await restart;
      expect(logged).toHaveBeenCalledWith(
        expect.stringContaining("Settings changed during restart"),
      );
    } finally {
      answer();
      vi.useRealTimers();
    }
  },
);

it.each(["saved", "stuck"])(
  "waits for the final settings warning within the restart log budget (%s)",
  async (outcome) => {
    persisted({});
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { worker, store } = await startOwner();
    const engine = await ownerEngine();
    await settingsHydrated();
    const { setThemeFollowsSystem } = await import("@/state/browserSettingsSlice");
    const log = await import("@/engine-client/logArchive");
    let finish!: () => void;
    const warning = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const append = vi.spyOn(log, "appendLogs").mockImplementation(async (lines) => {
      if (lines.some((line) => line.includes("Settings changed during restart")))
        await warning;
    });
    worker.terminate.mockImplementationOnce(() => {
      vi.spyOn(storage, "setItem").mockRejectedValue(new Error("quota"));
      store.dispatch(setThemeFollowsSystem(true));
    });
    vi.useFakeTimers();
    try {
      const restart = engine.reloadEngine();
      await vi.advanceTimersByTimeAsync(500);
      expect(append).toHaveBeenCalledWith([
        expect.stringContaining("Settings changed during restart"),
      ]);
      expect(reload).not.toHaveBeenCalled();
      if (outcome === "saved") finish();
      await vi.advanceTimersByTimeAsync(outcome === "saved" ? 5 : 1_505);
      expect(reload).toHaveBeenCalledOnce();
      await restart;
    } finally {
      finish();
      vi.useRealTimers();
    }
  },
);

it("lets the storage writes the engine sent finish before it reloads", async () => {
  persisted({ activeWallet: "fingerprint-b" });
  const reload = vi.fn();
  vi.stubGlobal("location", { reload });
  let finishWrite!: () => void;
  const local = (
    globalThis as unknown as {
      browser: { storage: { local: { set: ReturnType<typeof vi.fn> } } };
    }
  ).browser.storage.local;
  local.set.mockImplementationOnce(
    () => new Promise<void>((resolve) => (finishWrite = resolve)),
  );
  const { worker } = await startOwner();
  const engine = await ownerEngine();
  await settingsHydrated();
  worker.dispatchEvent(
    new MessageEvent("message", {
      data: {
        storageRequest: {
          id: 1,
          operation: "set",
          key: "file:swaps",
          value: [1],
        },
      },
    }),
  );
  await vi.waitFor(() => expect(local.set).toHaveBeenCalledOnce());

  const restart = engine.reloadEngine();
  await vi.waitFor(() => expect(worker.terminate).toHaveBeenCalledOnce());
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(reload).not.toHaveBeenCalled();
  finishWrite();
  await restart;
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
});

it("restarts after the deadline when a storage write never finishes, and the next start resumes swaps", async () => {
  persisted({ activeWallet: "fingerprint-b" });
  const reload = vi.fn();
  vi.stubGlobal("location", { reload });
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const local = (
    globalThis as unknown as {
      browser: { storage: { local: { set: ReturnType<typeof vi.fn> } } };
    }
  ).browser.storage.local;
  local.set.mockImplementationOnce(() => new Promise<void>(() => {}));
  const { worker, emit, store } = await startOwner();
  const engine = await ownerEngine();
  await settingsHydrated();
  emit(walletReady);
  emit({
    channelName: "SwapDrivers",
    event: [{ swap_id: "swap", kind: "Resume", phase: "Running" }],
  });
  worker.dispatchEvent(
    new MessageEvent("message", {
      data: {
        storageRequest: {
          id: 1,
          operation: "set",
          key: "file:swaps",
          value: [1],
        },
      },
    }),
  );
  await vi.waitFor(() => expect(local.set).toHaveBeenCalledOnce());

  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const restart = engine.reloadEngine();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3_000);
    await restart;
    await vi.advanceTimersByTimeAsync(0);
  } finally {
    vi.useRealTimers();
  }
  expect(reload).toHaveBeenCalledOnce();
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(logged).toHaveBeenCalledWith(
    expect.stringContaining("did not finish within 10 s"),
  );
  expect(store.getState().browserSettings.activeWallet).toBe("fingerprint-b");

  const next = await startOwner();
  next.emit({ engineLoad: { phase: "ready" } });
  await vi.waitFor(() =>
    expect(
      next.sent().find((r) => r.command.cmd === "setup_wallet")?.command,
    ).toMatchObject({ args: { remembered_wallet: "fingerprint-b" } }),
  );
  next.emit(walletReady);
  await vi.waitFor(() =>
    expect(next.sent().map((r) => r.command.cmd)).toContain("resume_all_swaps"),
  );
});

it.each([true, false])(
  "always closes the wallet: running, unfinished and unreadable swaps wait for it (opened: %s)",
  async (opened) => {
    persisted({ activeWallet: "fingerprint-b" });
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    const { emit, store, sent } = await startOwner();
    const engine = await ownerEngine();
    await settingsHydrated();
    if (opened) {
      emit({
        channelName: "WalletReady",
        event: {
          fingerprint: "fingerprint-b",
          address: "tb1q",
          network: "testnet",
          peer_id: "peer",
        },
      });
      await vi.waitFor(() =>
        expect(store.getState().engineQueries.autoResume.type).toBe("pending"),
      );
      emit({
        channelName: "SwapDrivers",
        event: [{ swap_id: "swap", kind: "Resume", phase: "Running" }],
      });
      emit({
        channelName: "ResumableSwaps",
        event: [
          {
            type: "Ready",
            content: { swap_id: "stranded", state_name: "btc is locked" },
          },
          {
            type: "Blocked",
            content: {
              swap_id: "unreadable",
              key_class: "State",
              reason: "Conflict",
            },
          },
        ],
      });
    } else {
      expect(store.getState().wallet.wallet).toBeNull();
    }
    const queries = () => sent().length;
    const before = queries();

    await engine.closeWallet();

    expect(queries()).toBe(before);
    expect(store.getState().browserSettings.activeWallet).toBeNull();
    expect(
      JSON.parse(
        JSON.parse(storage.getItem("persist:moksha-settings-v1")!).activeWallet,
      ),
    ).toBeNull();
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  },
);

it("does not close the wallet when its cleared selection cannot be saved", async () => {
  persisted({ activeWallet: "fingerprint-b" });
  const reload = vi.fn();
  vi.stubGlobal("location", { reload });
  const { emit, store, sent } = await startOwner();
  const engine = await ownerEngine();
  await settingsHydrated();
  const answer = (cmd: string, event?: object) => {
    const request = sent()
      .filter((r) => r.command.cmd === cmd)
      .at(-1)!;
    if (event) emit(event);
    emit({
      channelName: "CommandDone",
      event: { request_id: request.request_id, command: cmd },
    });
  };
  emit({
    channelName: "WalletReady",
    event: {
      fingerprint: "fingerprint-b",
      address: "tb1q",
      network: "testnet",
      peer_id: "peer",
    },
  });
  await vi.waitFor(() =>
    expect(store.getState().engineQueries.autoResume.type).toBe("pending"),
  );
  answer("resume_all_swaps");
  await vi.waitFor(() =>
    expect(store.getState().engineQueries.autoResume.type).toBe("ready"),
  );
  await (await import("@/state/store")).saveSettings();
  const full = vi.spyOn(storage, "setItem").mockImplementation(() => {
    throw new Error("quota exceeded");
  });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  await expect(engine.closeWallet()).rejects.toThrow("could not be saved");
  expect(store.getState().browserSettings.activeWallet).toBe("fingerprint-b");
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(reload).not.toHaveBeenCalled();
  full.mockRestore();
  expect(
    JSON.parse(
      JSON.parse(storage.getItem("persist:moksha-settings-v1")!).activeWallet,
    ),
  ).toBe("fingerprint-b");
  const sync = engine.sendCommand({ cmd: "sync_wallet" });
  answer("sync_wallet");
  await sync;
});

it("restarts by itself after a crash", async () => {
  persisted({ activeWallet: "fingerprint-b" });
  const reload = vi.fn();
  vi.stubGlobal("location", { reload });
  const crashed = await startOwner();
  crashed.emit({ engineLoad: { phase: "ready" } });
  vi.useFakeTimers();
  try {
    crashed.emit({ engineDied: { reason: "panicked" } });
    await vi.advanceTimersByTimeAsync(2_900);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(reload).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("restarts a crashing engine once without reopening its wallet, and blocks wallet and swap commands", async () => {
  persisted({ activeWallet: "fingerprint-b" });
  const reload = vi.fn();
  vi.stubGlobal("location", { reload });
  const crashed = await startOwner();
  const first = await ownerEngine();
  crashed.emit({ engineLoad: { phase: "ready" } });
  await vi.waitFor(() =>
    expect(crashed.sent().map((r) => r.command.cmd)).toContain("setup_wallet"),
  );
  await expect(first.restartInRecovery()).rejects.toThrow("stopped engine");
  crashed.emit({ engineDied: { reason: "panicked while opening" } });
  await first.restartInRecovery();
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());

  const recovery = await startOwner();
  const engine = await ownerEngine();
  expect(recovery.store.getState().engine.recovery).toBe(true);
  expect(sessionData).toEqual({});
  recovery.emit({ engineLoad: { phase: "ready" } });
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(recovery.sent().map((r) => r.command.cmd)).not.toContain(
    "setup_wallet",
  );
  expect(recovery.store.getState().browserSettings.activeWallet).toBe(
    "fingerprint-b",
  );
  for (const command of [
    {
      cmd: "setup_wallet",
      args: {
        esplora_urls: [],
        sync_servers: [],
        network: "testnet",
        monero_double_spend_safe_confirmations: 5,
      },
    },
    {
      cmd: "resolve_setup",
      args: { request_id: "setup", response: { type: "Continue" } },
    },
    {
      cmd: "start_swap",
      args: {
        maker: ["/maker"],
        btc_sats: 1,
        monero_receive_address: "4",
        monero_nodes: [],
      },
    },
    { cmd: "resume_swap", args: { swap_id: "swap", monero_nodes: [] } },
    { cmd: "wake_retry", args: { swap_id: "swap", retry_id: "wait" } },
    { cmd: "resume_all_swaps", args: { monero_nodes: [] } },
  ] as Command[])
    await expect(engine.sendCommand(command)).rejects.toThrow("recovery mode");
  engine.requestAutoResume();
  expect(recovery.store.getState().engineQueries.autoResume).toEqual({
    type: "idle",
  });
  await engine.reloadEngine();
  await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
  const normal = await startOwner();
  expect(normal.store.getState().engine.recovery).toBe(false);
  normal.emit({ engineLoad: { phase: "ready" } });
  await vi.waitFor(() =>
    expect(
      normal.sent().find((r) => r.command.cmd === "setup_wallet")?.command,
    ).toMatchObject({ args: { remembered_wallet: "fingerprint-b" } }),
  );
});

it("gives up a close whose preference write never comes back", async () => {
  persisted({ activeWallet: "fingerprint-b" });
  const reload = vi.fn();
  vi.stubGlobal("location", { reload });
  const { store } = await startOwner();
  const engine = await ownerEngine();
  await settingsHydrated();
  const { setTheme } = await import("gui-shared/store");
  let answer!: () => void;
  const stuck = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const setItem = vi.spyOn(storage, "setItem").mockImplementation(() => stuck);
  store.dispatch(setTheme("light" as never));

  vi.useFakeTimers();
  const closing = engine.closeWallet();
  const failed = closing.catch((error: unknown) => String(error));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await failed).toContain("The settings were not saved within 10 s");
  expect(reload).not.toHaveBeenCalled();
  expect(store.getState().browserSettings.activeWallet).toBe("fingerprint-b");
  vi.useRealTimers();
  setItem.mockRestore();
  answer();
});

it("retries a preference whose write failed once storage recovers, so restarts work again", async () => {
  persisted({ activeWallet: "fingerprint-b" });
  const reload = vi.fn();
  vi.stubGlobal("location", { reload });
  const { emit, store } = await startOwner();
  const engine = await ownerEngine();
  const { saveSettings } = await import("@/state/store");
  await settingsHydrated();
  const { setTheme } = await import("gui-shared/store");
  const sharedKey = "persist:moksha-shared-settings";
  const write = storage.setItem;
  let failing = true;
  const setItem = vi
    .spyOn(storage, "setItem")
    .mockImplementation((key: string, value: string) => {
      if (failing && key === sharedKey) throw new Error("quota exceeded");
      write(key, value);
    });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  store.dispatch(setTheme("light" as never));
  await expect(saveSettings()).rejects.toThrow("quota exceeded");
  emit({ engineDied: { reason: "panicked" } });
  await expect(engine.reloadEngine()).rejects.toThrow("could not be saved");
  expect(reload).not.toHaveBeenCalled();
  failing = false;
  await engine.restartInRecovery();
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  expect(JSON.parse(JSON.parse(storageData[sharedKey]).theme)).toBe("light");
  expect(store.getState().browserSettings.activeWallet).toBe("fingerprint-b");
  setItem.mockRestore();
});

it("shares scan recovery across tabs until the last one disconnects", async () => {
  const { hosts, emit, sent } = await startReopen("a");
  const { WALLET_UI_PORT } = await import("@/extension/platform/walletTab");
  const connect = () => {
    let close!: () => void;
    hosts.walletUi.serve({
      name: WALLET_UI_PORT,
      postMessage: vi.fn(),
      disconnect: vi.fn(),
      onMessage: { addListener: vi.fn() },
      onDisconnect: { addListener: (listener) => (close = listener) },
    });
    return close;
  };
  const open = (fingerprint: string) =>
    emit({
      channelName: "WalletReady",
      event: { fingerprint, address: "tb1q", network: "testnet", peer_id: "peer" },
    });
  const fail = () =>
    emit({
      channelName: "WalletOperationFinished",
      event: {
        operation: "sync",
        outcome: { type: "Failed", content: { error: "offline" } },
      },
    });
  const scans = () => sent().filter((r) => r.command.cmd === "sync_wallet");
  const started = (index: number) => {
    emit({ channelName: "WalletOperationStarted", event: { operation: "sync" } });
    emit({
      channelName: "CommandDone",
      event: { request_id: scans()[index].request_id, command: "sync_wallet" },
    });
  };
  vi.useFakeTimers();
  try {
    open("a");
    fail();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(scans()).toHaveLength(0);
    const closeA = connect();
    const closeB = connect();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(scans()).toHaveLength(1);
    started(0);
    fail();
    await vi.advanceTimersByTimeAsync(10_000);
    closeA();
    await vi.advanceTimersByTimeAsync(19_999);
    expect(scans()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(scans()).toHaveLength(2);
    emit({
      commandRejected: {
        request_id: scans()[1].request_id,
        error: "The engine is busy",
        busy: true,
      },
    });
    await vi.advanceTimersByTimeAsync(59_999);
    expect(scans()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(scans()).toHaveLength(3);
    started(2);
    fail();
    open("b");
    fail();
    await vi.advanceTimersByTimeAsync(14_999);
    expect(scans()).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(scans()).toHaveLength(4);
    closeB();
    const closeC = connect();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(scans()).toHaveLength(4);
    emit({
      commandRejected: {
        request_id: scans()[3].request_id,
        error: "The engine is busy",
        busy: true,
      },
    });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(scans()).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(scans()).toHaveLength(5);
    started(4);
    fail();
    closeC();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(scans()).toHaveLength(5);
  } finally {
    vi.useRealTimers();
  }
});

it("stores no page address with a website failure", async () => {
  const archive = await import("@/engine-client/logArchive");
  const append = vi.spyOn(archive, "appendLogs").mockResolvedValue(undefined as never);
  const { reportWebsiteFailure } = await import("./engineOwner");
  reportWebsiteFailure(null, new Error("Cannot access https://site.test/secret?a=1 now"));
  const stored = JSON.stringify(append.mock.calls);
  expect(stored).toContain("Cannot access <address> now");
  expect(stored).not.toContain("site.test");
});
