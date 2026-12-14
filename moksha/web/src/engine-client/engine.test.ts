import {
  BitcoinNetwork,
  BitcoinLockEstimatePurpose,
  type CommandRequest,
} from "gui-shared/models";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/extension/platform/extensionRole", () => ({
  extensionRole: "owner",
  isWidget: false,
}));
vi.mock("./extensionStorage", () => ({
  extensionStorageBridge: () => () => ({
    settled: async () => undefined,
    telemetry: () => {
      throw new Error("No storage telemetry in this test");
    },
  }),
}));
const enqueueSnackbar = vi.hoisted(() => vi.fn());
vi.mock("notistack", () => ({ enqueueSnackbar }));

const crashRecord = vi.hoisted(() => vi.fn());
vi.mock("./engineCrashes", () => ({
  createCrashStore: () => ({ record: crashRecord }),
}));

class FakeWorker {
  postMessage = vi.fn<(request: CommandRequest) => void>();
  terminate = vi.fn();
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
}

beforeEach(() => {
  crashRecord.mockClear();
  vi.useFakeTimers();
  vi.stubGlobal("document", {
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
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function loadEngine() {
  vi.resetModules();
  const engine = await import("./engine");
  const { store } = await import("@/state/store");

  const worker = new FakeWorker();
  engine.installEngineConnection({
    kind: "channel",
    send: (request) => worker.postMessage(request),
    onMessage: (handler) => {
      worker.onmessage = ({ data }) => handler.message(data);
      worker.onerror = ({ message }) => handler.failure(message);
    },
    close: () => worker.terminate(),
  });
  return { engine, store, worker };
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
        error: error === null ? null : { message: error, kind: "Other" },
      },
    }),
  } as MessageEvent<string>);
}

async function settle(): Promise<void> {
  for (let tick = 0; tick < 16; tick += 1) {
    await Promise.resolve();
  }
}

it("keeps the restart settings that it sends with the wallet setup", async () => {
  const { engine, store } = await loadEngine();
  expect(store.getState().browserSettings.engineSetup).toBeNull();
  void engine.sendCommand({
    cmd: "setup_wallet",
    args: {
      esplora_urls: ["https://esplora.test"],
      sync_servers: ["https://one.example", "https://two.example"],
      network: BitcoinNetwork.Testnet,
      monero_double_spend_safe_confirmations: 7,
      enable_apollo: false,
    },
  });
  expect(store.getState().browserSettings.engineSetup).toBeNull();
  expect(store.getState().browserSettings.setupSent).toEqual({
    esploraUrl: "https://esplora.test",
    syncServers: "https://one.example\nhttps://two.example",
    moneroLockConfirmations: 7,
    onChainBackup: false,
  });
});

describe("CAPTCHA handshake", () => {
  it("keeps the owner's request pending until the CAPTCHA task settles", async () => {
    const { engine, store, worker } = await loadEngine();
    const command = engine.sendCommand({
      cmd: "solve_captcha",
      args: { maker: ["fixture-maker"] },
    });
    const request = worker.postMessage.mock.calls.at(-1)![0];
    expect(store.getState().captcha.captchaRequest).toEqual({
      type: "pending",
    });

    completeCommand(worker, request, null);
    await command;
    expect(store.getState().captcha.captchaRequest).toEqual({
      type: "pending",
    });

    worker.onmessage?.({
      data: JSON.stringify({
        channelName: "CaptchaRequestSettled",
        event: { error: "The maker connection failed" },
      }),
    } as MessageEvent<string>);
    expect(store.getState().captcha.captchaRequest).toEqual({
      type: "failed",
      error: "The maker connection failed",
    });
  });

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

    expect(store.getState().captcha.captchaChallenges).toHaveLength(1);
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
    expect(store.getState().engine.lifecycle.phase).not.toBe("dead");
    expect(store.getState().captcha.captchaChallenges).toHaveLength(0);
  });
});

it("requests support authorization for the open wallet's peer ID", async () => {
  const { store, worker } = await loadEngine();
  const { supportPeerId, supportAuthorization } = await import("./supportPeer");
  const { walletReady } = await import("@/state/walletSlice");
  await expect(supportPeerId()).rejects.toThrow("No wallet is open");
  store.dispatch(
    walletReady({
      address: "address",
      fingerprint: "wallet-id",
      network: "mainnet",
      peer_id: "wallet-peer",
    }),
  );
  const result = supportAuthorization(await supportPeerId());
  const request = worker.postMessage.mock.calls.at(-1)?.[0];
  if (request?.command.cmd !== "support_authorization")
    throw new Error("support_authorization was not posted");
  expect(request.command.args.peer_id).toBe("wallet-peer");
  completeCommand(worker, request, "Wallet changed");
  await expect(result).rejects.toThrow("Wallet changed");
});

describe("secret queries", () => {
  type Engine = Awaited<ReturnType<typeof loadEngine>>["engine"];
  const queries = {
    get_seed_phrase: (engine: Engine) => engine.getSeedPhrase("wallet-id"),
    get_setup_seed: (engine: Engine) => engine.getSetupSeed("setup-request"),
    support_authorization: (engine: Engine) =>
      engine.supportAuthorization("wallet-peer"),
    export_wallet_backup: (engine: Engine) =>
      engine.exportWalletBackup(BitcoinNetwork.Mainnet, "wallet-id"),
  };

  it.each([
    {
      cmd: "get_seed_phrase",
      channelName: "SeedPhrase",
      event: { seed: "sensitive seed words" },
      expected: "sensitive seed words",
    },
    {
      cmd: "get_setup_seed",
      channelName: "SeedPhrase",
      event: { seed: "sensitive setup words" },
      expected: "sensitive setup words",
    },
    {
      cmd: "support_authorization",
      channelName: "SupportAuthorization",
      event: { authorization: "Peer proof" },
      expected: "Peer proof",
    },
    {
      cmd: "export_wallet_backup",
      channelName: "WalletBackup",
      event: {
        filename: "eigenwallet-2026-09-22_12-00Z.zip",
        archive: [1, 2, 3],
      },
      expected: {
        filename: "eigenwallet-2026-09-22_12-00Z.zip",
        archive: [1, 2, 3],
      },
    },
  ] as const)(
    "$cmd returns the correlated answer only after the command succeeds",
    async ({ cmd, channelName, event, expected }) => {
      const { engine, worker } = await loadEngine();
      const result = queries[cmd](engine);
      const request = worker.postMessage.mock.calls.at(-1)?.[0];
      if (request?.command.cmd !== cmd)
        throw new Error(`${cmd} was not posted`);
      const query_id = request.command.args.query_id;
      worker.onmessage?.({
        data: JSON.stringify({ channelName, event: { query_id, ...event } }),
      } as MessageEvent<string>);
      const completed = vi.fn();
      void result.then(completed);
      await settle();
      expect(completed).not.toHaveBeenCalled();

      completeCommand(worker, request, null);

      await expect(result).resolves.toEqual(
        typeof expected === "string" ? expected : { query_id, ...expected },
      );
    },
  );

  it.each([
    {
      cmd: "get_seed_phrase",
      error:
        "Failed to read the open wallet's seed phrase: The wallet wallet-id is not the open wallet",
      thrown: "is not the open wallet",
    },
    {
      cmd: "get_setup_seed",
      error:
        "Failed to read the seed of the wallet setup: No wallet-setup step is pending under setup-request",
      thrown: "No wallet-setup step is pending",
    },
    {
      cmd: "export_wallet_backup",
      error: "Storage unavailable",
      thrown: "Storage unavailable",
    },
    {
      cmd: "get_seed_phrase",
      error: null,
      thrown: "without returning a seed phrase",
    },
    {
      cmd: "support_authorization",
      error: null,
      thrown: "without returning an authorization",
    },
    {
      cmd: "export_wallet_backup",
      error: null,
      thrown: "without returning an archive",
    },
  ] as const)("$cmd rejects with $thrown", async ({ cmd, error, thrown }) => {
    const { engine, worker } = await loadEngine();
    const result = queries[cmd](engine);
    const request = worker.postMessage.mock.calls.at(-1)?.[0];
    if (request?.command.cmd !== cmd) throw new Error(`${cmd} was not posted`);
    completeCommand(worker, request, error);
    await expect(result).rejects.toThrow(thrown);
  });

  it("names the wallet and the setup step in the seed queries", async () => {
    const { engine, worker } = await loadEngine();
    void engine.getSeedPhrase("wallet-id");
    expect(worker.postMessage.mock.calls.at(-1)?.[0].command).toMatchObject({
      cmd: "get_seed_phrase",
      args: { fingerprint: "wallet-id" },
    });
    void engine.getSetupSeed("setup-request");
    expect(worker.postMessage.mock.calls.at(-1)?.[0].command).toMatchObject({
      cmd: "get_setup_seed",
      args: { request_id: "setup-request" },
    });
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

it("rejects a command of a full queue as busy and shows nothing in the background page", async () => {
  const { engine, worker } = await loadEngine();
  const command = engine.sendCommand({ cmd: "sync_wallet" });
  const request = worker.postMessage.mock.calls.at(-1)![0];
  worker.onmessage?.({
    data: JSON.stringify({
      commandRejected: {
        request_id: request.request_id,
        error: "The engine is busy",
        busy: true,
      },
    }),
  } as MessageEvent<string>);
  await expect(command).rejects.toMatchObject({
    name: "EngineBusy",
    message: "The engine is busy",
  });
  expect(enqueueSnackbar).not.toHaveBeenCalled();
});

it("stops the engine when it sends an unknown channel", async () => {
  const { store, worker } = await loadEngine();
  worker.onmessage?.({
    data: JSON.stringify({ channelName: "NoSuchChannel", event: {} }),
  } as MessageEvent<string>);
  expect(store.getState().engine.lifecycle).toMatchObject({
    phase: "dead",
    death: { reason: "The engine sent unknown channel NoSuchChannel" },
  });
  expect(crashRecord).toHaveBeenCalledWith(
    expect.objectContaining({
      detail: "The engine sent unknown channel NoSuchChannel",
    }),
  );
  expect(worker.terminate).toHaveBeenCalledOnce();
});

it("stops the engine when a listener effect throws", async () => {
  const { store, worker } = await loadEngine();
  const { startAppListening } = await import("@/state/listeners");
  const { createAction } = await import("@reduxjs/toolkit");
  const broken = createAction("test/broken");
  startAppListening({
    actionCreator: broken,
    effect: async () => {
      throw new Error("the listener broke");
    },
  });

  store.dispatch(broken());
  await settle();

  expect(store.getState().engine.lifecycle).toMatchObject({
    phase: "dead",
    death: {
      reason: "A listener of the engine failed: the listener broke",
    },
  });
  expect(worker.terminate).toHaveBeenCalledOnce();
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
    expect(store.getState().engineQueries.pastSwaps.type).toBe("failed");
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
    expect(store.getState().engineQueries.pastSwaps.type).toBe("ready");
    expect(worker.postMessage.mock.calls.at(-1)![0]).toBe(retry);
  });
});

describe("wallet transactions", () => {
  it("reads them again when a swap reports progress", async () => {
    const { worker } = await loadEngine();
    worker.onmessage?.({
      data: JSON.stringify({
        channelName: "SwapProgress",
        event: { swap_id: "swap", event: { type: "BtcRedeemed" } },
      }),
    } as MessageEvent<string>);

    expect(worker.postMessage.mock.calls.at(-1)![0].command?.cmd).toBe(
      "list_wallet_transactions",
    );
  });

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
    expect(store.getState().engineQueries.walletTransactions.type).toBe(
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
      store.getState().bitcoinLock.bitcoinLockEstimateStatus[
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
      store.getState().bitcoinLock.bitcoinLockEstimates[
        BitcoinLockEstimatePurpose.Entered
      ]?.entered_sats,
    ).toBe(100039);
    expect(estimates()).toHaveLength(2);
  });

  it("does not send a waiting estimate after the wallet resets its query state", async () => {
    const { engine, store, worker } = await loadEngine();
    const { engineQueriesStopped } = await import("@/state/engineQueriesSlice");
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
