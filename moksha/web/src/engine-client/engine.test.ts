import {
  BitcoinNetwork,
  BitcoinLockEstimatePurpose,
  type CommandRequest,
  type EngineEvent,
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
  onmessage: ((event: MessageEvent<string | EngineEvent>) => void) | null =
    null;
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

it("forwards the displayed driver run to the wallet owner", async () => {
  vi.resetModules();
  const engine = await import("./engine");
  const call = vi.fn(async () => undefined);
  engine.installEngineConnection({
    kind: "delegate",
    call,
    restartOwner: vi.fn(),
    reloadEngine: vi.fn(),
  });
  await engine.suspendSwap("swap", false, "displayed");
  expect(call).toHaveBeenCalledWith("suspendSwap", [
    "swap",
    false,
    "displayed",
  ]);
});

it("sends one cancel for a swap start that two controls cancel", async () => {
  const { engine, worker } = await loadEngine();
  const first = engine.cancelSetup("swap");
  const second = engine.cancelSetup("swap");
  await settle();
  expect(worker.postMessage).toHaveBeenCalledTimes(1);
  completeCommand(worker, worker.postMessage.mock.calls[0][0], "busy");
  await expect(first).rejects.toThrow("busy");
  await expect(second).rejects.toThrow("busy");

  const again = engine.cancelSetup("swap");
  await settle();
  expect(worker.postMessage).toHaveBeenCalledTimes(2);
  completeCommand(worker, worker.postMessage.mock.calls[1][0], null);
  await again;
});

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

it.each(["resolve_swap_start", "resolve_approval"] as const)(
  "sends one answer per pending question for %s",
  async (cmd) => {
    const { engine, worker } = await loadEngine();
    const decline = (id: string) =>
      cmd === "resolve_swap_start"
        ? engine.resolveSwapStart(id, { type: "Approval", content: false })
        : engine.resolveApproval(id, false);

    const offer = (request_id: string, answer: boolean | null) => {
      const content = {
        details: { swap_id: request_id },
        expiration_ts: Math.floor(Date.now() / 1000) + 60,
        answer,
      };
      const message =
        cmd === "resolve_swap_start"
          ? {
              channelName: "SwapStart",
              event: {
                request_id,
                flow_id: request_id,
                step: { type: "Approve", content: { ...content, context: {} } },
                answered: answer !== null,
              },
            }
          : {
              channelName: "LockBitcoinApproval",
              event: { request_id, ...content },
            };
      worker.onmessage?.(
        new MessageEvent("message", { data: JSON.stringify(message) }),
      );
    };
    offer("offer", null);
    offer("other", null);
    const first = decline("offer");
    const duplicate = decline("offer");
    expect(worker.postMessage).toHaveBeenCalledTimes(1);
    await expect(duplicate).rejects.toThrow("already being answered");
    const other = decline("other");
    expect(worker.postMessage).toHaveBeenCalledTimes(2);
    completeCommand(worker, worker.postMessage.mock.calls[1][0], null);
    await other;
    expect(engine.answerSent("offer")).toBe(true);
    completeCommand(worker, worker.postMessage.mock.calls[0][0], "busy");
    await expect(first).rejects.toThrow("busy");

    const retry = decline("offer");
    expect(worker.postMessage).toHaveBeenCalledTimes(3);
    completeCommand(worker, worker.postMessage.mock.calls[2][0], null);
    await retry;
    expect(engine.answerSent("offer")).toBe(true);
    offer("offer", false);
    expect(engine.answerSent("offer")).toBe(false);

    const stale = decline("offer");
    const missing = decline("missing");
    expect(worker.postMessage).toHaveBeenCalledTimes(3);
    await expect(stale).rejects.toThrow("no longer pending");
    await expect(missing).rejects.toThrow("no longer pending");
  },
);

it("sends the automatic setup answer that a cancelled restart had refused", async () => {
  const { engine, store, worker } = await loadEngine();
  engine.beginEngineRestart();
  worker.onmessage?.({
    data: JSON.stringify({
      channelName: "WalletSetup",
      event: {
        request_id: "intro",
        answered: false,
        step: { type: "Introduction", content: {} },
      },
    }),
  } as MessageEvent<string>);
  await Promise.resolve();
  expect(worker.postMessage).not.toHaveBeenCalled();
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  expect(store.getState().wallet.walletSetupError).not.toBeNull();

  engine.cancelEngineRestart();
  expect(store.getState().wallet.walletSetupError).toBeNull();
  expect(worker.postMessage).toHaveBeenCalledTimes(1);
  expect(worker.postMessage.mock.calls[0][0]).toMatchObject({
    command: {
      cmd: "resolve_setup",
      args: { request_id: "intro", response: { type: "Continue" } },
    },
  });
  engine.cancelEngineRestart();
  expect(worker.postMessage).toHaveBeenCalledTimes(1);
});

it("sends no setup answer to a dead engine when a restart is cancelled", async () => {
  const { engine, store, worker } = await loadEngine();
  engine.beginEngineRestart();
  worker.onmessage?.({
    data: JSON.stringify({
      channelName: "WalletSetup",
      event: {
        request_id: "intro",
        answered: false,
        step: { type: "Introduction", content: {} },
      },
    }),
  } as MessageEvent<string>);
  await Promise.resolve();
  worker.onmessage?.({
    data: JSON.stringify({ engineDied: { reason: "stopped" } }),
  } as MessageEvent<string>);
  const before = store.getState().wallet.walletSetupError;

  engine.cancelEngineRestart();
  expect(worker.postMessage).not.toHaveBeenCalled();
  expect(store.getState().engine.lifecycle.phase).toBe("dead");
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  expect(store.getState().wallet.walletSetupError).toBe(before);
});

it("rejects a second or late answer to a withdrawal before forwarding it to the worker", async () => {
  const { engine, store, worker } = await loadEngine();
  const { withdrawRequested } = await import("@/state/withdrawSlice");
  const { flowId } = store.dispatch(withdrawRequested("tb1q", 50_000)).payload;
  const step = (type: string, request_id?: string) =>
    worker.onmessage?.({
      data: JSON.stringify({
        channelName: "BitcoinWithdraw",
        event: {
          flow_id: flowId,
          step: { type, content: { request_id, details: {} } },
        },
      }),
    } as MessageEvent<string>);
  const answer = (request_id: string) =>
    engine.sendCommand({
      cmd: "resolve_withdraw",
      args: { request_id, accept: true },
    });
  step("Confirm", "ask");
  const before = worker.postMessage.mock.calls.length;

  void answer("ask").catch(() => undefined);
  expect(worker.postMessage).toHaveBeenCalledTimes(before + 1);
  await expect(answer("ask")).rejects.toThrow("already being answered");
  await expect(answer("other")).rejects.toThrow("no longer pending");
  step("Publishing");
  await expect(answer("ask")).rejects.toThrow("no longer pending");
  expect(worker.postMessage).toHaveBeenCalledTimes(before + 1);
});

it("rejects a late backup answer before forwarding it to the worker", async () => {
  const { engine, worker } = await loadEngine();
  const ask = (request_id: string) =>
    worker.onmessage?.({
      data: JSON.stringify({
        channelName: "WalletSetup",
        event: {
          request_id,
          answered: false,
          step: {
            type: "SeedDetails",
            content: { route: "backup", wallets: [] },
          },
        },
      }),
    } as MessageEvent<string>);
  const restore = (id: string) =>
    engine.resolveSetup(id, {
      type: "Choice",
      content: { type: "Backup", content: { archive: new Uint8Array([1, 2]) } },
    });

  ask("previous");
  ask("current");
  const stale = restore("previous");
  expect(worker.postMessage).not.toHaveBeenCalled();
  await expect(stale).rejects.toThrow("no longer pending");
  const current = restore("current");
  expect(worker.postMessage).toHaveBeenCalledTimes(1);
  completeCommand(worker, worker.postMessage.mock.calls[0][0], null);
  await current;

  ask("interrupted");
  worker.onerror?.({ message: "stopped" });
  await expect(restore("interrupted")).rejects.toThrow("engine has stopped");
  await expect(restore("interrupted")).rejects.toThrow("engine has stopped");
});

it("answers the setup step with the bytes of the backup file", async () => {
  const { engine, worker } = await loadEngine();
  worker.onmessage?.({
    data: JSON.stringify({
      channelName: "WalletSetup",
      event: {
        request_id: "restore",
        answered: false,
        step: {
          type: "SeedDetails",
          content: { route: "backup", wallets: [] },
        },
      },
    }),
  } as MessageEvent<string>);
  const archive = new Uint8Array([80, 75, 0, 255]);
  void engine.restoreWalletBackup("restore", new File([archive], "backup.zip"));
  await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledOnce());
  expect(worker.postMessage.mock.calls[0][0].command).toEqual({
    cmd: "resolve_setup",
    args: {
      request_id: "restore",
      response: {
        type: "Choice",
        content: { type: "Backup", content: { archive } },
      },
    },
  });
});

it("keeps a newer setup answer pending when an older one fails", async () => {
  const { engine, worker } = await loadEngine();
  const ask = (request_id: string) =>
    worker.onmessage?.({
      data: JSON.stringify({
        channelName: "WalletSetup",
        event: {
          request_id,
          answered: false,
          step: { type: "ChooseSeed", content: { wallets: [] } },
        },
      }),
    } as MessageEvent<string>);
  const back = (id: string) => engine.resolveSetup(id, { type: "Back" });

  ask("first");
  worker.postMessage.mockImplementationOnce(() => {
    throw new Error("could not post");
  });
  await expect(back("first")).rejects.toThrow("could not post");
  const first = back("first");
  ask("second");
  const second = back("second");
  completeCommand(worker, worker.postMessage.mock.calls[1][0], "late failure");
  await expect(first).rejects.toThrow("late failure");
  await expect(back("second")).rejects.toThrow("already been submitted");
  expect(worker.postMessage).toHaveBeenCalledTimes(3);
  completeCommand(worker, worker.postMessage.mock.calls[2][0], null);
  await second;
});

it("allows another setup answer only if the first command failed", async () => {
  const { engine, worker } = await loadEngine();
  worker.onmessage?.({
    data: JSON.stringify({
      channelName: "WalletSetup",
      event: {
        request_id: "choose",
        answered: false,
        step: { type: "ChooseSeed", content: { wallets: [] } },
      },
    }),
  } as MessageEvent<string>);
  const back = () => engine.resolveSetup("choose", { type: "Back" });
  const first = back();
  const duplicate = back();
  expect(worker.postMessage).toHaveBeenCalledTimes(1);
  await expect(duplicate).rejects.toThrow("already been submitted");
  completeCommand(worker, worker.postMessage.mock.calls[0][0], "busy");
  await expect(first).rejects.toThrow("busy");

  const retry = back();
  completeCommand(worker, worker.postMessage.mock.calls[1][0], null);
  await retry;
  await expect(back()).rejects.toThrow("already been submitted");
  expect(worker.postMessage).toHaveBeenCalledTimes(2);
});

it("keeps the first setup settings when a second tab retries", async () => {
  const { engine, store, worker } = await loadEngine();
  const { setupWalletCommand } = await import("@/state/walletSlice");
  const setup = (backup: boolean) =>
    setupWalletCommand("", "", BitcoinNetwork.Testnet, 7, backup, null);
  const first = engine.sendCommand(setup(false));
  const retry = engine.sendCommand(setup(true));
  expect(store.getState().browserSettings.setupSent?.onChainBackup).toBe(false);
  await expect(retry).rejects.toThrow(
    "Wallet setup was already in progress. This retry was skipped.",
  );

  worker.onmessage?.({
    data: JSON.stringify({
      channelName: "WalletOperationStarted",
      event: { operation: "setup" },
    }),
  } as MessageEvent<string>);
  completeCommand(worker, worker.postMessage.mock.calls[0][0], null);
  await first;
  await expect(engine.sendCommand(setup(true))).rejects.toThrow(
    "Wallet setup was already in progress",
  );
  expect(worker.postMessage).toHaveBeenCalledTimes(1);
  expect(store.getState().browserSettings.setupSent?.onChainBackup).toBe(false);
});

it("allows retry after setup fails but not after the wallet opens", async () => {
  const { engine, store, worker } = await loadEngine();
  const { setupWalletCommand, walletReady } = await import("@/state/walletSlice");
  const setup = setupWalletCommand("", "", BitcoinNetwork.Testnet, 7, true, null);
  const failed = engine.sendCommand(setup);
  completeCommand(worker, worker.postMessage.mock.calls[0][0], "setup failed");
  await expect(failed).rejects.toThrow("setup failed");

  const retry = engine.sendCommand(setup);
  completeCommand(worker, worker.postMessage.mock.calls[1][0], null);
  await retry;
  store.dispatch(
    walletReady({
      fingerprint: "wallet",
      address: "address",
      network: "testnet",
      peer_id: "peer",
    }),
  );
  await expect(engine.sendCommand(setup)).rejects.toThrow("Close the open wallet");
  expect(worker.postMessage).toHaveBeenCalledTimes(2);
});

describe("CAPTCHA handshake", () => {
  it("allows only one CAPTCHA request until settlement or a failed send", async () => {
    const { engine, worker } = await loadEngine();
    const solve = () => engine.solveCaptcha(["fixture-maker"]);
    const first = solve();
    const duplicate = solve();
    expect(worker.postMessage).toHaveBeenCalledTimes(1);
    await expect(duplicate).rejects.toThrow("already in progress");
    completeCommand(worker, worker.postMessage.mock.calls[0][0], null);
    await first;
    await expect(solve()).rejects.toThrow("already in progress");
    expect(worker.postMessage).toHaveBeenCalledTimes(1);

    worker.onmessage?.({
      data: JSON.stringify({
        channelName: "CaptchaRequestSettled",
        event: { maker_peer_id: "maker", error: "offline" },
      }),
    } as MessageEvent<string>);
    const next = solve();
    completeCommand(worker, worker.postMessage.mock.calls[1][0], "busy");
    await expect(next).rejects.toThrow("busy");
    const retry = solve();
    completeCommand(worker, worker.postMessage.mock.calls[2][0], null);
    await retry;
  });

  it("keeps the owner's request pending until the CAPTCHA task settles", async () => {
    const { engine, store, worker } = await loadEngine();
    const command = engine.sendCommand({
      cmd: "solve_captcha",
      args: { maker: ["fixture-maker"] },
    });
    const request = worker.postMessage.mock.calls.at(-1)![0];
    expect(store.getState().captcha.captchaRequest).toEqual({
      type: "pending",
      retryOf: null,
    });

    completeCommand(worker, request, null);
    await command;
    expect(store.getState().captcha.captchaRequest).toEqual({
      type: "pending",
      retryOf: null,
    });

    worker.onmessage?.({
      data: JSON.stringify({
        channelName: "CaptchaRequestSettled",
        event: { maker_peer_id: "maker", error: "The maker connection failed" },
      }),
    } as MessageEvent<string>);
    expect(store.getState().captcha.captchaRequest).toEqual({
      type: "idle",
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

describe("seed phrase and wallet backup queries", () => {
  type Engine = Awaited<ReturnType<typeof loadEngine>>["engine"];
  const queries = {
    get_seed_phrase: (engine: Engine) => engine.getSeedPhrase("wallet-id"),
    get_setup_seed: (engine: Engine) => engine.getSetupSeed("setup-request"),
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

      await expect(result).resolves.toBe(expected);
    },
  );

  it("returns the backup bytes as a file after the command succeeds", async () => {
    const { engine, worker } = await loadEngine();
    const result = queries.export_wallet_backup(engine);
    const request = worker.postMessage.mock.calls.at(-1)![0];
    if (request.command.cmd !== "export_wallet_backup")
      throw new Error("export_wallet_backup was not posted");
    const archive = new Uint8Array([80, 75, 0, 255]);
    worker.onmessage?.({
      data: {
        channelName: "WalletBackup",
        event: {
          query_id: request.command.args.query_id,
          filename: "backup.zip",
          archive,
        },
      },
    } as MessageEvent<EngineEvent>);
    const completed = vi.fn();
    void result.then(completed);
    await settle();
    expect(completed).not.toHaveBeenCalled();

    completeCommand(worker, request, null);
    const file = await result;
    expect(file.name).toBe("backup.zip");
    expect(file.type).toBe("application/zip");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(archive);
  });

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

  it("keeps overlapping backup answers separate when one export fails", async () => {
    const { engine, worker } = await loadEngine();
    const first = engine.exportWalletBackup(BitcoinNetwork.Testnet, "first");
    const second = engine.exportWalletBackup(BitcoinNetwork.Testnet, "second");
    const [[a], [b]] = worker.postMessage.mock.calls.slice(-2);

    for (const request of [b, a]) {
      if (request.command.cmd !== "export_wallet_backup")
        throw new Error("Expected a backup request");
      const { query_id, fingerprint } = request.command.args;
      worker.onmessage?.({
        data: {
          channelName: "WalletBackup",
          event: {
            query_id,
            filename: fingerprint,
            archive: new Uint8Array([request === a ? 1 : 2]),
          },
        },
      } as MessageEvent<EngineEvent>);
    }

    completeCommand(worker, a, "Export failed");
    await expect(first).rejects.toThrow("Export failed");
    completeCommand(worker, b, null);
    const file = await second;
    expect(file.name).toBe("second");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(
      new Uint8Array([2]),
    );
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
