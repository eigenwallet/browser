import {
  BitcoinNetwork,
  BitcoinLockEstimatePurpose,
  type CommandRequest,
} from "gui-shared/models";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";

vi.mock("./extensionRole", () => ({ extensionRole: "owner" }));
vi.mock("./extensionTransport", () => ({
  usesExtension: false,
  ExtensionTransport: class {},
}));
vi.mock("./extensionStorage", () => ({
  extensionStorageBridge: () => () => async () => undefined,
}));

const crashRecord = vi.hoisted(() => vi.fn());
vi.mock("./engineCrashes", () => ({
  browserCrashes: { record: crashRecord },
  crashReplica: null,
}));

class FakeWorker {
  static latest: FakeWorker | null = null;

  postMessage = vi.fn<(request: CommandRequest) => void>();
  terminate = vi.fn();
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  onmessageerror: (() => void) | null = null;

  constructor() {
    FakeWorker.latest = this;
  }
}

const WALLET_REPLACEMENT_REFUSAL =
  "A wallet replacement is in progress, so no swap driver can start";

let warn: MockInstance<typeof console.warn>;

beforeEach(() => {
  FakeWorker.latest = null;
  crashRecord.mockClear();
  vi.useFakeTimers();
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal("document", {
    baseURI: "https://example.test/moksha/",
    querySelector: () => null,
    head: { appendChild: () => undefined, insertBefore: () => undefined },
    createElement: () => ({
      setAttribute: () => undefined,
      appendChild: () => undefined,
      style: {},
    }),
  });
  const session: Record<string, unknown> = {};
  vi.stubGlobal("browser", {
    storage: {
      session: {
        get: async (key: string) =>
          key in session ? { [key]: session[key] } : {},
        set: async (values: Record<string, unknown>) => {
          Object.assign(session, values);
        },
        remove: async () => undefined,
      },
    },
  });
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function loadEngine() {
  vi.resetModules();
  const engine = await import("./engine");
  const { store } = await import("./store");
  const swaps = await import("./browserSwapsSlice");

  const worker = FakeWorker.latest;
  if (worker == null) {
    throw new Error("importing engine.ts did not construct a worker");
  }

  warn.mockClear();
  return { engine, store, swaps, worker };
}

function autoResumeRequests(worker: FakeWorker): CommandRequest[] {
  return worker.postMessage.mock.calls
    .map(([request]) => request)
    .filter((request) => request.command.cmd === "resume_all_swaps");
}

function completeCommand(
  worker: FakeWorker,
  request: CommandRequest,
  error: string | null,
): void {
  worker.onmessage?.({
    data: JSON.stringify({
      channelName: "CommandDone",
      event: {
        request_id: request.request_id,
        command: request.command.cmd,
        error,
      },
    }),
  } as MessageEvent<string>);
}

async function settle(): Promise<void> {
  for (let tick = 0; tick < 16; tick += 1) {
    await Promise.resolve();
  }
}

async function refuseLatestAttempt(worker: FakeWorker): Promise<void> {
  const requests = autoResumeRequests(worker);
  completeCommand(
    worker,
    requests[requests.length - 1],
    WALLET_REPLACEMENT_REFUSAL,
  );
  await settle();
}

describe("CAPTCHA handshake", () => {
  it("routes a challenge through the store and returns the correlated token", async () => {
    const { engine, store, worker } = await loadEngine();
    worker.onmessage?.({
      data: JSON.stringify({
        channelName: "CaptchaChallenge",
        event: {
          request_id: "captcha-request",
          site_key: "site-key",
          timeout_secs: 120,
        },
      }),
    } as MessageEvent<string>);

    expect(store.getState().browserTaker.captchaChallenges).toHaveLength(1);
    const completion = engine.resolveCaptcha(
      "captcha-request",
      "single-use-token",
    );
    const request = worker.postMessage.mock.calls.at(-1)?.[0];
    if (request == null) {
      throw new Error("the CAPTCHA response was not posted");
    }
    expect(request.command).toEqual({
      cmd: "resolve_captcha",
      args: {
        request_id: "captcha-request",
        token: "single-use-token",
      },
    });
    completeCommand(worker, request, null);
    worker.onmessage?.({
      data: JSON.stringify({
        channelName: "CaptchaFinished",
        event: {
          request_id: "captcha-request",
          resolution: { type: "Verified" },
        },
      }),
    } as MessageEvent<string>);
    const completed = vi.fn();
    void completion.then(completed);
    await settle();

    expect(completed).toHaveBeenCalledOnce();
    expect(store.getState().browserTaker.died).toBeNull();
    expect(store.getState().browserTaker.captchaChallenges).toHaveLength(0);
  });
});

describe("seed phrase query", () => {
  it("returns the correlated phrase only after the command succeeds", async () => {
    const { engine, worker } = await loadEngine();
    const result = engine.getSeedPhrase();
    const request = worker.postMessage.mock.calls.at(-1)?.[0];
    if (request?.command.cmd !== "get_seed_phrase") {
      throw new Error("the seed phrase query was not posted");
    }

    worker.onmessage?.({
      data: JSON.stringify({
        channelName: "SeedPhrase",
        event: {
          query_id: request.command.args.query_id,
          seed: "sensitive seed words",
        },
      }),
    } as MessageEvent<string>);
    const completed = vi.fn();
    void result.then(completed);
    await settle();
    expect(completed).not.toHaveBeenCalled();

    completeCommand(worker, request, null);

    await expect(result).resolves.toBe("sensitive seed words");
  });

  it("propagates the no-wallet command error", async () => {
    const { engine, worker } = await loadEngine();
    const result = engine.getSeedPhrase();
    const request = worker.postMessage.mock.calls.at(-1)?.[0];
    if (request?.command.cmd !== "get_seed_phrase") {
      throw new Error("the seed phrase query was not posted");
    }

    completeCommand(
      worker,
      request,
      "Failed to read the active wallet's seed phrase: No wallet yet",
    );

    await expect(result).rejects.toThrow("No wallet yet");
  });
});

describe("wallet backup query", () => {
  it("returns the archive after success without retaining it in Redux", async () => {
    const { engine, worker, store } = await loadEngine();
    const before = store.getState();
    const result = engine.exportWalletBackup(
      BitcoinNetwork.Mainnet,
      "wallet-id",
    );
    const request = worker.postMessage.mock.calls.at(-1)?.[0];
    if (request?.command.cmd !== "export_wallet_backup") {
      throw new Error("the backup query was not posted");
    }
    const backup = {
      query_id: request.command.args.query_id,
      filename: "eigenwallet-2026-09-22_12-00Z.zip",
      archive: [1, 2, 3],
    };
    worker.onmessage?.({
      data: JSON.stringify({ channelName: "WalletBackup", event: backup }),
    } as MessageEvent<string>);
    const completed = vi.fn();
    void result.then(completed);
    await settle();
    expect(completed).not.toHaveBeenCalled();
    completeCommand(worker, request, null);
    await expect(result).resolves.toEqual(backup);
    expect(store.getState()).toBe(before);
  });

  it("rejects a failed export or a success with no archive", async () => {
    const { engine, worker } = await loadEngine();
    for (const error of ["Storage unavailable", null]) {
      const result = engine.exportWalletBackup(
        BitcoinNetwork.Mainnet,
        "wallet-id",
      );
      const request = worker.postMessage.mock.calls.at(-1)?.[0];
      if (request == null) throw new Error("no request");
      completeCommand(worker, request, error);
      await expect(result).rejects.toThrow(
        error ?? "without returning an archive",
      );
    }
  });
});

describe("requestAutoResume", () => {
  it("retries a refused resume until one succeeds, then stops", async () => {
    const { engine, store, worker } = await loadEngine();

    engine.requestAutoResume();
    await settle();
    expect(autoResumeRequests(worker)).toHaveLength(1);

    await refuseLatestAttempt(worker);
    await vi.advanceTimersByTimeAsync(500);
    await settle();
    expect(autoResumeRequests(worker)).toHaveLength(2);

    await refuseLatestAttempt(worker);
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    const succeeding = autoResumeRequests(worker);
    expect(succeeding).toHaveLength(3);

    completeCommand(worker, succeeding[2], null);
    await settle();
    expect(store.getState().browserSwaps.autoResumeStatus).toEqual({
      type: "ready",
    });

    await vi.advanceTimersByTimeAsync(120_000);
    await settle();
    expect(autoResumeRequests(worker)).toHaveLength(3);
  });

  it("stays pending across the backoff instead of reporting a failure", async () => {
    const { engine, store, worker } = await loadEngine();

    engine.requestAutoResume();
    await settle();

    for (let attempt = 0; attempt < 4; attempt += 1) {
      await refuseLatestAttempt(worker);
      expect(store.getState().browserSwaps.autoResumeStatus.type).toBe(
        "pending",
      );
      await vi.advanceTimersByTimeAsync(30_000);
      await settle();
      expect(store.getState().browserSwaps.autoResumeStatus.type).toBe(
        "pending",
      );
    }

    expect(autoResumeRequests(worker)).toHaveLength(5);
  });

  it("refuses to start a second chain while one is running", async () => {
    const { engine, worker } = await loadEngine();

    engine.requestAutoResume();
    await settle();
    await refuseLatestAttempt(worker);

    engine.requestAutoResume();
    engine.requestAutoResume();
    await settle();
    expect(autoResumeRequests(worker)).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(500);
    await settle();
    expect(autoResumeRequests(worker)).toHaveLength(2);
  });

  it("doubles the wait up to the ceiling and no further", async () => {
    const { engine, worker } = await loadEngine();

    engine.requestAutoResume();
    await settle();

    const waits = [500, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000];

    for (const [index, waitMs] of waits.entries()) {
      await refuseLatestAttempt(worker);

      await vi.advanceTimersByTimeAsync(waitMs - 1);
      await settle();
      expect(autoResumeRequests(worker)).toHaveLength(index + 1);

      await vi.advanceTimersByTimeAsync(1);
      await settle();
      expect(autoResumeRequests(worker)).toHaveLength(index + 2);
    }
  });

  it("logs the attempt number, the wait and the error of every refusal", async () => {
    const { engine, worker } = await loadEngine();

    engine.requestAutoResume();
    await settle();

    await refuseLatestAttempt(worker);
    expect(warn).toHaveBeenCalledWith(
      "Startup auto-resume attempt 1 failed, retrying in 500ms",
      WALLET_REPLACEMENT_REFUSAL,
    );

    await vi.advanceTimersByTimeAsync(500);
    await settle();
    await refuseLatestAttempt(worker);
    expect(warn).toHaveBeenCalledWith(
      "Startup auto-resume attempt 2 failed, retrying in 1000ms",
      WALLET_REPLACEMENT_REFUSAL,
    );

    const chainWarnings = warn.mock.calls.filter(([message]) =>
      String(message).startsWith("Startup auto-resume attempt"),
    );
    expect(chainWarnings).toHaveLength(2);
  });

  it("abandons a chain whose wallet was replaced", async () => {
    const { engine, store, swaps, worker } = await loadEngine();

    engine.requestAutoResume();
    await settle();
    await refuseLatestAttempt(worker);

    store.dispatch(swaps.browserWalletChanged());
    engine.requestAutoResume();
    await settle();
    expect(autoResumeRequests(worker)).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(120_000);
    await settle();
    expect(autoResumeRequests(worker)).toHaveLength(2);
    expect(store.getState().browserSwaps.autoResumeStatus.type).toBe("pending");
  });

  it("stops retrying at an engine that died, and reports why", async () => {
    const { engine, store, worker } = await loadEngine();

    engine.requestAutoResume();
    await settle();
    expect(autoResumeRequests(worker)).toHaveLength(1);

    worker.onmessage?.({
      data: JSON.stringify({ engineDied: { reason: "the wasm trapped" } }),
    } as MessageEvent<string>);
    await settle();

    expect(store.getState().browserSwaps.autoResumeStatus).toEqual({
      type: "failed",
      error: "the engine stopped before resume_all_swaps finished",
    });

    await vi.advanceTimersByTimeAsync(120_000);
    await settle();
    expect(autoResumeRequests(worker)).toHaveLength(1);
  });

  it("stops a mid-backoff chain the moment the engine dies", async () => {
    const { engine, store, worker } = await loadEngine();

    engine.requestAutoResume();
    await settle();
    await refuseLatestAttempt(worker);

    worker.onmessage?.({
      data: JSON.stringify({ engineDied: { reason: "the wasm trapped" } }),
    } as MessageEvent<string>);
    await settle();

    expect(store.getState().browserSwaps.autoResumeStatus).toEqual({
      type: "failed",
      error: WALLET_REPLACEMENT_REFUSAL,
    });

    await vi.advanceTimersByTimeAsync(120_000);
    await settle();
    expect(autoResumeRequests(worker)).toHaveLength(1);
  });
});

it("archives a fatal stack exactly once before terminating the worker", async () => {
  const { worker } = await loadEngine();
  const reason = "panicked at wallet.rs:42\nStack:\nengine::wallet";
  worker.onmessage?.({
    data: JSON.stringify({ engineWasmHash: "loaded-build" }),
  } as MessageEvent<string>);
  worker.onmessage?.({
    data: JSON.stringify({ engineDied: { reason } }),
  } as MessageEvent<string>);
  worker.onerror?.({ message: "duplicate event" });
  expect(crashRecord).toHaveBeenCalledTimes(1);
  expect(crashRecord).toHaveBeenCalledWith(
    expect.objectContaining({ detail: reason, wasmHash: "loaded-build" }),
  );
  expect(crashRecord.mock.invocationCallOrder[0]).toBeLessThan(
    worker.terminate.mock.invocationCallOrder[0],
  );
});

describe("past swap history", () => {
  it("loads every page automatically and retries a failed page", async () => {
    const { engine, store, worker } = await loadEngine();
    engine.refreshPastSwaps();
    const first = worker.postMessage.mock.calls.at(-1)![0];
    expect(first.command).toMatchObject({
      cmd: "list_past_swaps",
      args: { offset: 0 },
    });
    worker.onmessage?.({
      data: JSON.stringify({
        channelName: "PastSwaps",
        event: { swaps: [], offset: 0, next_offset: 10 },
      }),
    } as MessageEvent<string>);
    completeCommand(worker, first, null);
    await settle();

    const second = worker.postMessage.mock.calls.at(-1)![0];
    expect(second.command).toMatchObject({
      cmd: "list_past_swaps",
      args: { offset: 10 },
    });
    completeCommand(worker, second, "database unavailable");
    await settle();
    expect(store.getState().browserTaker.pastSwapsStatus.type).toBe("failed");
    expect(worker.postMessage.mock.calls.at(-1)![0]).toBe(second);

    engine.loadOlderPastSwaps();
    const retry = worker.postMessage.mock.calls.at(-1)![0];
    expect(retry.command).toEqual(second.command);
    worker.onmessage?.({
      data: JSON.stringify({
        channelName: "PastSwaps",
        event: { swaps: [], offset: 10 },
      }),
    } as MessageEvent<string>);
    completeCommand(worker, retry, null);
    await settle();
    expect(store.getState().browserTaker.pastSwapsStatus.type).toBe("ready");
    expect(worker.postMessage.mock.calls.at(-1)![0]).toBe(retry);
  });
});

describe("wallet transactions", () => {
  it("reads them again after a wallet status that arrived during a read", async () => {
    const { store, worker } = await loadEngine();
    const reads = () =>
      worker.postMessage.mock.calls
        .map(([request]) => request)
        .filter(
          (request) => request.command?.cmd === "list_wallet_transactions",
        );
    const status = {
      confirmed_sats: 1,
      pending_sats: 0,
      max_giveable_sats: 0,
      max_giveable_fee_sats: 0,
      chain_height: 7,
      address: "tb1qexample",
    };
    const walletStatus = () =>
      worker.onmessage?.({
        data: JSON.stringify({
          channelName: "BitcoinWalletStatus",
          event: status,
        }),
      } as MessageEvent<string>);

    walletStatus();
    walletStatus();
    expect(reads()).toHaveLength(1);

    worker.onmessage?.({
      data: JSON.stringify({ channelName: "WalletTransactions", event: [] }),
    } as MessageEvent<string>);
    completeCommand(worker, reads()[0], null);
    await settle();
    expect(reads()).toHaveLength(2);

    completeCommand(worker, reads()[1], "wallet unavailable");
    await settle();
    expect(store.getState().browserTaker.walletTransactionsStatus.type).toBe(
      "failed",
    );
    expect(reads()).toHaveLength(2);
  });
});

describe("amount estimate queue", () => {
  it("keeps only the latest amount waiting behind a slow estimate", async () => {
    const { engine, store, worker } = await loadEngine();
    for (let entered_sats = 100000; entered_sats < 100040; entered_sats++) {
      engine.requestBitcoinLockEstimate(BitcoinLockEstimatePurpose.Entered, {
        type: "Entered",
        content: { entered_sats },
      });
    }
    const estimates = () =>
      worker.postMessage.mock.calls
        .map(([r]) => r)
        .filter((r) => r.command.cmd === "estimate_bitcoin_lock");
    expect(estimates()).toHaveLength(1);
    completeCommand(worker, estimates()[0], "An obsolete estimate failed");
    await settle();
    expect(estimates()).toHaveLength(2);
    const latest = estimates()[1];
    if (latest.command.cmd !== "estimate_bitcoin_lock")
      throw new Error("Expected estimate");
    expect(latest.command.args.input).toEqual({
      type: "Entered",
      content: { entered_sats: 100039 },
    });
    expect(
      store.getState().browserTaker.bitcoinLockEstimateStatus[
        BitcoinLockEstimatePurpose.Entered
      ].type,
    ).toBe("pending");
    worker.onmessage?.({
      data: JSON.stringify({
        channelName: "BitcoinLockAmountEstimate",
        event: {
          query_id: latest.command.args.query_id,
          purpose: BitcoinLockEstimatePurpose.Entered,
          entered_sats: 100039,
          lock_sats: 99039,
          fee_sats: 1000,
        },
      }),
    } as MessageEvent<string>);
    completeCommand(worker, latest, null);
    await settle();
    expect(
      store.getState().browserTaker.bitcoinLockEstimates[
        BitcoinLockEstimatePurpose.Entered
      ]?.entered_sats,
    ).toBe(100039);
    expect(estimates()).toHaveLength(2);
  });

  it("does not send a waiting estimate after the wallet resets its query state", async () => {
    const { engine, store, worker } = await loadEngine();
    const { engineQueriesStopped } = await import("./browserTakerSlice");
    engine.requestBitcoinLockEstimate(BitcoinLockEstimatePurpose.Entered, {
      type: "Entered",
      content: { entered_sats: 100000 },
    });
    engine.requestBitcoinLockEstimate(BitcoinLockEstimatePurpose.Entered, {
      type: "Entered",
      content: { entered_sats: 200000 },
    });
    const estimates = () =>
      worker.postMessage.mock.calls
        .map(([r]) => r)
        .filter((r) => r.command.cmd === "estimate_bitcoin_lock");
    store.dispatch(engineQueriesStopped("The wallet stopped"));
    completeCommand(worker, estimates()[0], "The wallet stopped");
    await settle();
    expect(estimates()).toHaveLength(1);
  });
});
