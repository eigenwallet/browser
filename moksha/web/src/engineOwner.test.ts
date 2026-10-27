import type { Command, CommandRequest } from "gui-shared/models";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const role = vi.hoisted(() => ({ value: "owner" as string }));
vi.mock("./extensionRole", () => ({
  get extensionRole() {
    return role.value;
  },
}));
vi.mock("./extensionTransport", () => ({
  usesExtension: false,
  ExtensionTransport: class {},
}));
vi.mock("./engineCrashes", () => ({
  browserCrashes: { record: vi.fn() },
  crashReplica: null,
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

const sessionData: Record<string, unknown> = {};

function persisted(fields: Record<string, unknown>) {
  for (const key of Object.keys(storageData)) delete storageData[key];
  storageData["persist:moksha-browser-taker-v3"] = JSON.stringify({
    ...Object.fromEntries(
      Object.entries(fields).map(([key, value]) => [
        key,
        JSON.stringify(value),
      ]),
    ),
    _persist: JSON.stringify({ version: 3, rehydrated: true }),
  });
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("self", globalThis);
}

beforeEach(() => {
  FakeWorker.created = [];
  role.value = "owner";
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
      local: { get: vi.fn(), set: vi.fn(), remove: vi.fn() },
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
      onConnect: { addListener: vi.fn() },
      onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    tabs: {},
  });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(async () => {
  await (await import("./store")).persistor?.flush();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function startOwner() {
  vi.resetModules();
  const engine = await import("./engine");
  const { store } = await import("./store");
  const worker = FakeWorker.created.at(-1)!;
  const focusWallet = vi.fn(async () => undefined);
  const websites = await engine.startExtensionOwner({ focusWallet });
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
  return { store, emit, sent, complete, focusWallet, websites };
}

function setupStep(wallets: string[]) {
  return {
    channelName: "WalletSetup",
    event: {
      request_id: "setup-1",
      answered: false,
      step: {
        type: "SeedDetails",
        content: {
          route: "open",
          error: null,
          wallets: wallets.map((id) => ({ id, created_at_ms: 1 })),
        },
      },
    },
  };
}

async function startReopen(activeWallet: string) {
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

it("asks the engine to open exactly the last opened wallet when the browser starts", async () => {
  const { sent, emit, store } = await startReopen("fingerprint-b");
  expect(setupCommand(sent)).toMatchObject({
    cmd: "setup_wallet",
    args: { remembered_wallet: "fingerprint-b" },
  });
  emit({
    channelName: "WalletReady",
    event: {
      fingerprint: "fingerprint-b",
      mnemonic: "",
      address: "tb1q",
      network: "testnet",
      peer_id: "peer",
    },
  });
  await vi.waitFor(() =>
    expect(store.getState().browserTaker.wallet?.fingerprint).toBe(
      "fingerprint-b",
    ),
  );
  expect(sent().map((request) => request.command.cmd)).not.toContain(
    "resolve_setup",
  );
  expect(FakeWorker.created).toHaveLength(1);
});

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
    expect(store.getState().browserTaker.walletSetupError).toContain(
      "no longer stored",
    ),
  );
  expect(store.getState().browserTaker.activeWallet).toBeNull();
  expect(store.getState().browserTaker.walletSetup?.request_id).toBe(
    "choose-1",
  );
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
    expect(store.getState().browserTaker.walletSetup?.request_id).toBe(
      "details-1",
    ),
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(store.getState().browserTaker.activeWallet).toBe("fingerprint-b");
  expect(store.getState().browserTaker.walletSetupError).toBeNull();
  expect(sent().map((request) => request.command.cmd)).not.toContain(
    "resolve_setup",
  );
});

it("starts setup without a selected wallet, naming no wallet", async () => {
  persisted({});
  const { sent, emit } = await startOwner();
  emit({ engineLoad: { phase: "ready" } });
  await vi.waitFor(() =>
    expect(sent().map((request) => request.command.cmd)).toContain(
      "setup_wallet",
    ),
  );
  expect(setupCommand(sent).args).not.toHaveProperty("remembered_wallet");
});

it("never starts a worker in a background.html opened manually in a tab", async () => {
  role.value = "rejected";
  persisted({});
  vi.resetModules();
  await expect(import("./engine")).rejects.toThrow("background view");
  expect(FakeWorker.created).toEqual([]);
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

it("leaves a CAPTCHA to connected websites and surfaces it when the last one closes", async () => {
  persisted({});
  const { emit, focusWallet } = await startOwner();
  const { websiteConnected } = await import("./extensionConnections");
  const first = websiteConnected("https://orange.test", false);
  const second = websiteConnected("https://orange.test", true);
  emit({
    channelName: "CaptchaChallenge",
    event: {
      request_id: "captcha-site",
      site_key: "key",
      timeout_secs: 60,
      required: true,
    },
  });
  emit({ channelName: "CaptchaAvailable", event: { peer_id: "peer" } });
  first();
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(focusWallet).not.toHaveBeenCalled();
  second();
  await vi.waitFor(() => expect(focusWallet).toHaveBeenCalledOnce());
  websiteConnected("https://orange.test", false)();
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(focusWallet).toHaveBeenCalledOnce();
});

it.each([false, true])(
  "opens the wallet tab for setup after approving a site when no wallet is selected (focus fails: %s)",
  async (focusFails) => {
    persisted({});
    const port = {
      postMessage: vi.fn((message: { type: string }) => {
        if (message.type === "attach")
          queueMicrotask(() => receive({ type: "ready" }));
      }),
      disconnect: vi.fn(),
      onMessage: {
        addListener: (fn: (message: object) => void) => (receive = fn),
      },
      onDisconnect: { addListener: vi.fn() },
    };
    let receive!: (message: object) => void;
    (globalThis as unknown as { browser: { tabs: object } }).browser.tabs = {
      connect: () => port,
    };
    const { websites, focusWallet, sent } = await startOwner();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    if (focusFails) focusWallet.mockRejectedValueOnce(new Error("no window"));
    await expect(
      websites.attach({
        origin: "https://orange.test",
        network: "testnet",
        session: "session",
        tabId: 1,
        privateWindow: false,
      }),
    ).resolves.toEqual({ ready: true });
    expect(focusWallet).toHaveBeenCalledOnce();
    expect(port.disconnect).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(logged).toHaveBeenCalledTimes(focusFails ? 1 : 0),
    );
    logged.mockRestore();
    expect(sent().map((request) => request.command.cmd)).not.toContain(
      "setup_wallet",
    );
  },
);

it("closes the wallet for a backup restore only when the engine reports no swap", async () => {
  persisted({ activeWallet: "fingerprint-b" });
  const reload = vi.fn();
  vi.stubGlobal("location", { reload });
  const { emit, store, sent } = await startOwner();
  const engine = await import("./engine");
  await (
    await import("./store")
  ).storeHydrated;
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
  const resumableQueries = () =>
    sent().filter((r) => r.command.cmd === "list_resumable_swaps").length;
  const answerChecks = async (drivers: object[]) => {
    const before = resumableQueries();
    answer("list_swap_drivers", { channelName: "SwapDrivers", event: drivers });
    await vi.waitFor(() => expect(resumableQueries()).toBe(before + 1));
    answer("list_resumable_swaps", {
      channelName: "ResumableSwaps",
      event: [],
    });
  };
  emit({
    channelName: "WalletReady",
    event: {
      fingerprint: "fingerprint-b",
      mnemonic: "",
      address: "tb1q",
      network: "testnet",
      peer_id: "peer",
    },
  });
  await vi.waitFor(() =>
    expect(store.getState().browserSwaps.autoResumeStatus.type).toBe("pending"),
  );
  answer("resume_all_swaps");
  await vi.waitFor(() =>
    expect(store.getState().browserSwaps.autoResumeStatus.type).toBe("ready"),
  );
  answer("list_swap_drivers", { channelName: "SwapDrivers", event: [] });
  const driverQueries = () =>
    sent().filter((r) => r.command.cmd === "list_swap_drivers").length;
  let checked = driverQueries();

  const refused = engine.closeWallet();
  await vi.waitFor(() => expect(driverQueries()).toBe(checked + 1));
  checked += 1;
  await expect(
    engine.sendCommand({
      cmd: "resume_swap",
      args: { swap_id: "swap", monero_nodes: [] },
    }),
  ).rejects.toThrow("restarting");
  await answerChecks([{ swap_id: "swap", kind: "Resume", phase: "Running" }]);
  await expect(refused).rejects.toThrow("running swaps");
  expect(store.getState().browserTaker.activeWallet).toBe("fingerprint-b");
  expect(reload).not.toHaveBeenCalled();

  const resume = engine.sendCommand({
    cmd: "resume_swap",
    args: { swap_id: "swap", monero_nodes: [] },
  });
  await expect(engine.closeWallet()).rejects.toThrow("still being processed");
  const resumeRequest = sent().find((r) => r.command.cmd === "resume_swap")!;
  emit({
    channelName: "CommandDone",
    event: { request_id: resumeRequest.request_id, command: "resume_swap" },
  });
  await resume;

  const closed = engine.closeWallet();
  await vi.waitFor(() => expect(driverQueries()).toBe(checked + 1));
  await answerChecks([]);
  await closed;
  expect(store.getState().browserTaker.activeWallet).toBeNull();
  expect(
    JSON.parse(
      JSON.parse(storage.getItem("persist:moksha-browser-taker-v3")!)
        .activeWallet,
    ),
  ).toBeNull();
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
});

it("does not close a wallet with unresumed swaps or a pending auto-resume, but restarts a dead engine", async () => {
  persisted({ activeWallet: "fingerprint-b" });
  const reload = vi.fn();
  vi.stubGlobal("location", { reload });
  const { emit, store, sent } = await startOwner();
  const engine = await import("./engine");
  await (
    await import("./store")
  ).storeHydrated;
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
      mnemonic: "",
      address: "tb1q",
      network: "testnet",
      peer_id: "peer",
    },
  });
  await vi.waitFor(() =>
    expect(store.getState().browserSwaps.autoResumeStatus.type).toBe("pending"),
  );
  await expect(engine.closeWallet()).rejects.toThrow("still being resumed");
  answer("resume_all_swaps");
  await vi.waitFor(() =>
    expect(store.getState().browserSwaps.autoResumeStatus.type).toBe("ready"),
  );

  const resumableQueries = () =>
    sent().filter((r) => r.command.cmd === "list_resumable_swaps").length;
  const before = resumableQueries();
  const closing = engine.closeWallet();
  await vi.waitFor(() =>
    expect(
      sent().filter((r) => r.command.cmd === "list_swap_drivers").length,
    ).toBeGreaterThan(0),
  );
  answer("list_swap_drivers", { channelName: "SwapDrivers", event: [] });
  await vi.waitFor(() => expect(resumableQueries()).toBe(before + 1));
  answer("list_resumable_swaps", {
    channelName: "ResumableSwaps",
    event: [
      {
        type: "Ready",
        content: { swap_id: "stranded", state_name: "btc is locked" },
      },
    ],
  });
  await expect(closing).rejects.toThrow("unfinished swaps");
  expect(store.getState().browserTaker.activeWallet).toBe("fingerprint-b");

  emit({ engineDied: { reason: "panicked" } });
  await expect(engine.closeWallet()).rejects.toThrow(
    "Restart wallet engine first",
  );
  expect(store.getState().browserTaker.activeWallet).toBe("fingerprint-b");
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(reload).not.toHaveBeenCalled();
  expect(
    JSON.parse(
      JSON.parse(storage.getItem("persist:moksha-browser-taker-v3")!)
        .activeWallet,
    ),
  ).toBe("fingerprint-b");
  await engine.reloadEngine();
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  expect(store.getState().browserTaker.activeWallet).toBe("fingerprint-b");
});

it("does not close a selected wallet that has not opened yet, but can restart it", async () => {
  persisted({ activeWallet: "fingerprint-b" });
  const reload = vi.fn();
  vi.stubGlobal("location", { reload });
  const { store, sent, emit } = await startOwner();
  const engine = await import("./engine");
  await (
    await import("./store")
  ).storeHydrated;
  expect(store.getState().browserTaker.wallet).toBeNull();
  await expect(engine.closeWallet()).rejects.toThrow("has not opened yet");
  expect(store.getState().browserTaker.activeWallet).toBe("fingerprint-b");
  expect(sent().map((r) => r.command.cmd)).not.toContain("list_swap_drivers");
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(reload).not.toHaveBeenCalled();

  const restart = engine.reloadEngine();
  await vi.waitFor(() =>
    expect(sent().map((r) => r.command.cmd)).toContain("list_swap_drivers"),
  );
  const request = sent()
    .filter((r) => r.command.cmd === "list_swap_drivers")
    .at(-1)!;
  emit({ channelName: "SwapDrivers", event: [] });
  emit({
    channelName: "CommandDone",
    event: { request_id: request.request_id, command: "list_swap_drivers" },
  });
  await restart;
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  expect(
    JSON.parse(
      JSON.parse(storage.getItem("persist:moksha-browser-taker-v3")!)
        .activeWallet,
    ),
  ).toBe("fingerprint-b");
});

it("does not close a wallet whose stored swap records cannot be read, but can restart it", async () => {
  persisted({ activeWallet: "fingerprint-b" });
  const reload = vi.fn();
  vi.stubGlobal("location", { reload });
  const { emit, store, sent } = await startOwner();
  const engine = await import("./engine");
  await (
    await import("./store")
  ).storeHydrated;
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
      mnemonic: "",
      address: "tb1q",
      network: "testnet",
      peer_id: "peer",
    },
  });
  await vi.waitFor(() =>
    expect(store.getState().browserSwaps.autoResumeStatus.type).toBe("pending"),
  );
  answer("resume_all_swaps");
  await vi.waitFor(() =>
    expect(store.getState().browserSwaps.autoResumeStatus.type).toBe("ready"),
  );
  const resumableQueries = () =>
    sent().filter((r) => r.command.cmd === "list_resumable_swaps").length;
  const before = resumableQueries();
  const closing = engine.closeWallet();
  await vi.waitFor(() =>
    expect(
      sent().filter((r) => r.command.cmd === "list_swap_drivers").length,
    ).toBeGreaterThan(0),
  );
  answer("list_swap_drivers", { channelName: "SwapDrivers", event: [] });
  await vi.waitFor(() => expect(resumableQueries()).toBe(before + 1));
  answer("list_resumable_swaps", {
    channelName: "ResumableSwaps",
    event: [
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
  await expect(closing).rejects.toThrow("need attention");
  expect(store.getState().browserTaker.activeWallet).toBe("fingerprint-b");
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(reload).not.toHaveBeenCalled();
  expect(
    JSON.parse(
      JSON.parse(storage.getItem("persist:moksha-browser-taker-v3")!)
        .activeWallet,
    ),
  ).toBe("fingerprint-b");

  const restart = engine.reloadEngine();
  await vi.waitFor(() =>
    expect(
      sent().filter((r) => r.command.cmd === "list_swap_drivers").length,
    ).toBeGreaterThan(1),
  );
  answer("list_swap_drivers", { channelName: "SwapDrivers", event: [] });
  await restart;
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  expect(store.getState().browserTaker.activeWallet).toBe("fingerprint-b");
});

it("gives up a restart whose engine check never answers, and a late answer changes nothing", async () => {
  persisted({ activeWallet: "fingerprint-b" });
  const reload = vi.fn();
  vi.stubGlobal("location", { reload });
  const { emit, store, sent } = await startOwner();
  const engine = await import("./engine");
  await (
    await import("./store")
  ).storeHydrated;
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
      mnemonic: "",
      address: "tb1q",
      network: "testnet",
      peer_id: "peer",
    },
  });
  await vi.waitFor(() =>
    expect(store.getState().browserSwaps.autoResumeStatus.type).toBe("pending"),
  );
  answer("resume_all_swaps");
  await vi.waitFor(() =>
    expect(store.getState().browserSwaps.autoResumeStatus.type).toBe("ready"),
  );
  answer("list_swap_drivers", { channelName: "SwapDrivers", event: [] });
  const queries = () =>
    sent().filter((r) => r.command.cmd === "list_swap_drivers").length;
  const before = queries();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const closing = engine.closeWallet();
    await vi.waitFor(() => expect(queries()).toBe(before + 1));
    const refused = expect(closing).rejects.toThrow("did not answer");
    await vi.advanceTimersByTimeAsync(30_000);
    await refused;
  } finally {
    vi.useRealTimers();
  }
  const sync = engine.sendCommand({ cmd: "sync_wallet" });
  answer("sync_wallet");
  await sync;
  const resumableQueries = () =>
    sent().filter((r) => r.command.cmd === "list_resumable_swaps").length;
  const resumable = resumableQueries();
  const late = sent().filter((r) => r.command.cmd === "list_swap_drivers")[
    before
  ];
  emit({ channelName: "SwapDrivers", event: [] });
  emit({
    channelName: "CommandDone",
    event: { request_id: late.request_id, command: "list_swap_drivers" },
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(resumableQueries()).toBe(resumable);
  expect(reload).not.toHaveBeenCalled();
  expect(store.getState().browserTaker.activeWallet).toBe("fingerprint-b");
});

it("does not close the wallet when its cleared selection cannot be saved", async () => {
  persisted({ activeWallet: "fingerprint-b" });
  const reload = vi.fn();
  vi.stubGlobal("location", { reload });
  const { emit, store, sent } = await startOwner();
  const engine = await import("./engine");
  await (
    await import("./store")
  ).storeHydrated;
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
      mnemonic: "",
      address: "tb1q",
      network: "testnet",
      peer_id: "peer",
    },
  });
  await vi.waitFor(() =>
    expect(store.getState().browserSwaps.autoResumeStatus.type).toBe("pending"),
  );
  answer("resume_all_swaps");
  await vi.waitFor(() =>
    expect(store.getState().browserSwaps.autoResumeStatus.type).toBe("ready"),
  );
  await (await import("./store")).saveSettings();
  const full = vi.spyOn(storage, "setItem").mockImplementation(() => {
    throw new Error("quota exceeded");
  });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const resumable = () =>
    sent().filter((r) => r.command.cmd === "list_resumable_swaps").length;
  const before = resumable();
  const closing = engine.closeWallet();
  await vi.waitFor(() =>
    expect(
      sent().filter((r) => r.command.cmd === "list_swap_drivers").length,
    ).toBeGreaterThan(0),
  );
  answer("list_swap_drivers", { channelName: "SwapDrivers", event: [] });
  await vi.waitFor(() => expect(resumable()).toBe(before + 1));
  answer("list_resumable_swaps", { channelName: "ResumableSwaps", event: [] });
  await expect(closing).rejects.toThrow("could not be saved");
  expect(store.getState().browserTaker.activeWallet).toBe("fingerprint-b");
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(reload).not.toHaveBeenCalled();
  full.mockRestore();
  expect(
    JSON.parse(
      JSON.parse(storage.getItem("persist:moksha-browser-taker-v3")!)
        .activeWallet,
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
  const first = await import("./engine");
  crashed.emit({ engineLoad: { phase: "ready" } });
  await vi.waitFor(() =>
    expect(crashed.sent().map((r) => r.command.cmd)).toContain("setup_wallet"),
  );
  await expect(first.restartInRecovery()).rejects.toThrow("stopped engine");
  crashed.emit({ engineDied: { reason: "panicked while opening" } });
  await first.restartInRecovery();
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());

  const recovery = await startOwner();
  const engine = await import("./engine");
  const { recoveryModeSnapshot } = await import("./recoveryMode");
  expect(recoveryModeSnapshot()).toBe(true);
  expect(sessionData).toEqual({});
  recovery.emit({ engineLoad: { phase: "ready" } });
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(recovery.sent().map((r) => r.command.cmd)).not.toContain(
    "setup_wallet",
  );
  expect(recovery.store.getState().browserTaker.activeWallet).toBe(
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
  expect(recovery.store.getState().browserSwaps.autoResumeStatus.type).toBe(
    "idle",
  );
  await expect(engine.closeWallet()).rejects.toThrow("has not opened yet");

  const restart = engine.reloadEngine();
  await vi.waitFor(() =>
    expect(recovery.sent().map((r) => r.command.cmd)).toContain(
      "list_swap_drivers",
    ),
  );
  const drivers = recovery
    .sent()
    .filter((r) => r.command.cmd === "list_swap_drivers")
    .at(-1)!;
  recovery.emit({ channelName: "SwapDrivers", event: [] });
  recovery.emit({
    channelName: "CommandDone",
    event: { request_id: drivers.request_id, command: "list_swap_drivers" },
  });
  await restart;
  await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
  const normal = await startOwner();
  expect((await import("./recoveryMode")).recoveryModeSnapshot()).toBe(false);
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
  const engine = await import("./engine");
  const { saveSettings, storeHydrated } = await import("./store");
  await storeHydrated;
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
  expect(store.getState().browserTaker.activeWallet).toBe("fingerprint-b");
  setItem.mockRestore();
});
