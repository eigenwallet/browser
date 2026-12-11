import type { Command, CommandRequest } from "gui-shared/models";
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

class FakeWorker extends EventTarget {
  static created: FakeWorker[] = [];
  postMessage = vi.fn<(request: CommandRequest) => void>();
  terminate = vi.fn();
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  onmessageerror: (() => void) | null = null;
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

it("reads the setup seed of the step that a wallet tab names", async () => {
  persisted({});
  const owner = await startOwner();
  owner.emit({ engineLoad: { phase: "ready" } });
  const { WALLET_UI_PORT } = await import("@/protocol/walletUiProtocol");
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
  const { WALLET_UI_PORT } = await import("@/protocol/walletUiProtocol");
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
  return { engine, answers, completeAll };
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
      args: { swap_id: "setup-swap", disable_auto_resume: true },
    },
  ]);
  completeAll();
  await closing;
});

it("keeps an answer from the window as the only answer when the window then closes", async () => {
  const { engine, answers, completeAll } = await offerAndSetupWaiting();
  const accepted = engine.resolveApproval("offer", true);
  const cancelled = engine.cancelSwap("setup-swap", true);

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
        args: { swap_id: "setup-swap", disable_auto_resume: true },
      },
    ]),
  );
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
