import { createAction, type UnknownAction } from "@reduxjs/toolkit";
import {
  type BitcoinLockAmountInput,
  BitcoinLockEstimatePurpose,
  type Command,
  type EngineEvent,
  SwapDriverKind,
  type SyncSummary,
  WalletSetupRoute,
} from "gui-shared/models";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bitcoinLockEstimateWanted } from "./bitcoinLockSlice";

interface SentCommand {
  command: Command;
  resolve: () => void;
  reject: (error: Error) => void;
}

function fakeEngine(usesExtension: boolean) {
  const sent: SentCommand[] = [];
  return {
    sent,
    engine: {
      sendCommand: vi.fn(
        (command: Command) =>
          new Promise<void>((resolve, reject) => {
            sent.push({ command, resolve, reject });
          }),
      ),
      clearCrashes: vi.fn(),
      usesExtension,
    },
  };
}

async function loadStore() {
  vi.resetModules();
  const { store } = await import("./store");
  const listeners = await import("./listeners");
  return { store, listeners };
}

async function loadListeners({ usesExtension = false } = {}) {
  const { store, listeners } = await loadStore();
  const actions: string[] = [];
  listeners.startAppListening({
    predicate: () => true,
    effect: (action: UnknownAction) => {
      actions.push(action.type);
    },
  });
  const fake = fakeEngine(usesExtension);
  listeners.startEngineListeners(fake.engine, (error) => {
    throw error;
  });
  const commands = () => fake.sent.map(({ command }) => command);
  return { store, listeners, actions, commands, ...fake };
}

async function settle(): Promise<void> {
  for (let tick = 0; tick < 16; tick += 1) {
    await Promise.resolve();
  }
}

describe("the listener middleware", () => {
  it("runs a listener after the reducers applied its action", async () => {
    const { store, listeners } = await loadStore();
    const { walletSetupFailed } = await import("./walletSlice");
    const seen: unknown[] = [];
    listeners.startAppListening({
      actionCreator: walletSetupFailed,
      effect: (_action, api) => {
        seen.push(api.getState().wallet.walletSetupError);
      },
    });

    store.dispatch(walletSetupFailed("The engine refused"));

    expect(seen).toEqual([store.getState().wallet.walletSetupError]);
    expect(seen[0]).not.toBeNull();
  });

  it("lets a listener dispatch before the dispatch that started it returns", async () => {
    const { store, listeners } = await loadStore();
    const started = createAction("test/started");
    const followed = createAction("test/followed");
    const order: string[] = [];
    listeners.startAppListening({
      actionCreator: started,
      effect: (_action, api) => {
        api.dispatch(followed());
      },
    });
    listeners.startAppListening({
      actionCreator: followed,
      effect: () => {
        order.push("followed");
      },
    });

    store.dispatch(started());
    order.push("returned");

    expect(order).toEqual(["followed", "returned"]);
  });
});

describe("engineQueryWanted", () => {
  it.each([
    { key: "memoryUsage", cmd: "memory_usage" },
    { key: "apolloStatus", cmd: "apollo_status" },
    { key: "moneroScannerWorkload", cmd: "monero_scanner_workload" },
    { key: "syncSummary", cmd: "sync_summary" },
    { key: "swapDrivers", cmd: "list_swap_drivers" },
    { key: "resumableSwaps", cmd: "list_resumable_swaps" },
  ] as const)(
    "sends $cmd once while it is pending and records its outcome",
    async ({ key, cmd }) => {
      const { store, listeners, actions, commands, sent } =
        await loadListeners();

      store.dispatch(listeners.engineQueryWanted(key));
      store.dispatch(listeners.engineQueryWanted(key));

      expect(commands()).toEqual([{ cmd }]);
      expect(actions).toEqual([
        "engineQueries/wanted",
        "engineQueries/engineQueryRequested",
        "engineQueries/wanted",
      ]);
      expect(store.getState().engineQueries[key].type).toBe("pending");

      sent[0].reject(new Error("The engine refused"));
      await settle();
      expect(store.getState().engineQueries[key]).toEqual({
        type: "failed",
        error: "The engine refused",
      });

      store.dispatch(listeners.engineQueryWanted(key));
      expect(commands()).toEqual([{ cmd }, { cmd }]);
    },
  );

  it("reloads the past swaps from the first page", async () => {
    const { store, listeners, actions, commands } = await loadListeners();

    store.dispatch(listeners.engineQueryWanted("pastSwaps"));
    store.dispatch(listeners.engineQueryWanted("pastSwaps"));

    expect(commands()).toEqual([
      { cmd: "list_past_swaps", args: { limit: 10, offset: 0 } },
    ]);
    expect(actions.slice(0, 3)).toEqual([
      "engineQueries/wanted",
      "history/pastSwapsReloaded",
      "engineQueries/engineQueryRequested",
    ]);
  });

  it("loads the next page of past swaps after a page that has one", async () => {
    const { store, listeners, commands, sent } = await loadListeners();
    const { engineEvent } = await import("@/protocol/engineEvent");

    store.dispatch(listeners.engineQueryWanted("pastSwaps"));
    store.dispatch(
      engineEvent({
        channelName: "PastSwaps",
        event: { swaps: [], offset: 0, next_offset: 10 },
      }),
    );
    sent[0].resolve();
    await settle();

    expect(commands()).toEqual([
      { cmd: "list_past_swaps", args: { limit: 10, offset: 0 } },
      { cmd: "list_past_swaps", args: { limit: 10, offset: 10 } },
    ]);
  });

  it("reads the wallet transactions again when a refresh came during a read", async () => {
    const { store, listeners, commands, sent } = await loadListeners();
    const wanted = () =>
      store.dispatch(listeners.engineQueryWanted("walletTransactions"));

    wanted();
    wanted();
    expect(commands()).toEqual([{ cmd: "list_wallet_transactions" }]);

    sent[0].reject(new Error("wallet unavailable"));
    await settle();
    expect(commands()).toEqual([
      { cmd: "list_wallet_transactions" },
      { cmd: "list_wallet_transactions" },
    ]);
  });

  it("never reads the wallet transactions in a website", async () => {
    const { store, listeners, commands } = await loadListeners({
      usesExtension: true,
    });

    store.dispatch(listeners.engineQueryWanted("walletTransactions"));

    expect(commands()).toEqual([]);
    expect(store.getState().engineQueries.walletTransactions.type).toBe("idle");
  });
});

describe("olderPastSwapsWanted", () => {
  it("loads the page at the next offset and nothing after the oldest page", async () => {
    const { store, listeners, commands, sent } = await loadListeners();
    const { engineEvent } = await import("@/protocol/engineEvent");
    store.dispatch(
      engineEvent({
        channelName: "PastSwaps",
        event: { swaps: [], offset: 0, next_offset: 20 },
      }),
    );

    store.dispatch(listeners.olderPastSwapsWanted());
    expect(commands()).toEqual([
      { cmd: "list_past_swaps", args: { limit: 10, offset: 20 } },
    ]);

    store.dispatch(
      engineEvent({
        channelName: "PastSwaps",
        event: { swaps: [], offset: 20 },
      }),
    );
    sent[0].resolve();
    await settle();
    store.dispatch(listeners.olderPastSwapsWanted());
    expect(commands()).toHaveLength(1);
    expect(store.getState().engineQueries.pastSwaps.type).toBe("ready");
  });
});

describe("engineCrashesClearWanted", () => {
  it("clears the crash history of the page", async () => {
    const { store, listeners, engine } = await loadListeners();

    store.dispatch(listeners.engineCrashesClearWanted());

    expect(engine.clearCrashes).toHaveBeenCalledOnce();
  });
});

describe("autoResumeRequested", () => {
  const WALLET_REPLACEMENT_REFUSAL =
    "A wallet replacement is in progress, so no swap driver can start";

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function loadAutoResume(options?: { usesExtension?: boolean }) {
    const loaded = await loadListeners(options);
    const attempts = () =>
      loaded.sent.filter(({ command }) => command.cmd === "resume_all_swaps");
    const request = () =>
      loaded.store.dispatch(loaded.listeners.autoResumeRequested());
    const status = () => loaded.store.getState().engineQueries.autoResume;
    const refuseLatest = async () => {
      attempts().at(-1)!.reject(new Error(WALLET_REPLACEMENT_REFUSAL));
      await settle();
    };
    const engineDies = async () => {
      const { engineDeathReceived } = await import("./engineSlice");
      loaded.store.dispatch(
        engineDeathReceived({ reason: "the wasm trapped" }),
      );
    };
    return { ...loaded, attempts, request, status, refuseLatest, engineDies };
  }

  it("retries a refused resume until one succeeds, then stops", async () => {
    const { attempts, request, status, refuseLatest } = await loadAutoResume();

    request();
    await settle();
    expect(attempts()).toHaveLength(1);

    await refuseLatest();
    await vi.advanceTimersByTimeAsync(500);
    await settle();
    expect(attempts()).toHaveLength(2);

    await refuseLatest();
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(attempts()).toHaveLength(3);
    expect(console.warn).toHaveBeenCalledTimes(2);
    expect(console.warn).toHaveBeenLastCalledWith(
      "Startup auto-resume attempt 2 failed, retrying in 1000ms",
      WALLET_REPLACEMENT_REFUSAL,
    );

    attempts()[2].resolve();
    await settle();
    expect(status()).toEqual({ type: "ready" });

    await vi.advanceTimersByTimeAsync(120_000);
    await settle();
    expect(attempts()).toHaveLength(3);
  });

  it("sends the Monero nodes of the settings", async () => {
    const { store, attempts, request } = await loadAutoResume();
    const { setMoneroNode } = await import("./browserSettingsSlice");
    store.dispatch(
      setMoneroNode(" http://node-a:18081 \n\nhttp://node-b:18081"),
    );

    request();

    expect(attempts()[0].command).toEqual({
      cmd: "resume_all_swaps",
      args: { monero_nodes: ["http://node-a:18081", "http://node-b:18081"] },
    });
  });

  it("refuses to start a second chain while one is running", async () => {
    const { attempts, request, refuseLatest } = await loadAutoResume();

    request();
    await settle();
    await refuseLatest();

    request();
    request();
    await settle();
    expect(attempts()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(500);
    await settle();
    expect(attempts()).toHaveLength(2);
  });

  it("stays pending and doubles the wait up to the ceiling and no further", async () => {
    const { attempts, request, status, refuseLatest } = await loadAutoResume();

    request();
    await settle();

    const waits = [500, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000];

    for (const [index, waitMs] of waits.entries()) {
      await refuseLatest();
      expect(status().type).toBe("pending");

      await vi.advanceTimersByTimeAsync(waitMs - 1);
      await settle();
      expect(attempts()).toHaveLength(index + 1);

      await vi.advanceTimersByTimeAsync(1);
      await settle();
      expect(attempts()).toHaveLength(index + 2);
      expect(status().type).toBe("pending");
    }
  });

  it.each([{ usesExtension: true }, { usesExtension: false }])(
    "starts no chain in a website or in recovery mode (website: $usesExtension)",
    async ({ usesExtension }) => {
      const { store, attempts, request, status } = await loadAutoResume({
        usesExtension,
      });
      if (!usesExtension) {
        const { recoveryModeStarted } = await import("./engineSlice");
        store.dispatch(recoveryModeStarted());
      }

      request();

      expect(attempts()).toHaveLength(0);
      expect(status()).toEqual({ type: "idle" });
    },
  );

  it("abandons a chain whose wallet was replaced during its wait", async () => {
    const { store, actions, attempts, request, status, refuseLatest } =
      await loadAutoResume();
    const { browserWalletChanged } = await import("./swapsSlice");

    request();
    await settle();
    await refuseLatest();

    store.dispatch(browserWalletChanged());
    request();
    await settle();
    expect(attempts()).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(120_000);
    await settle();
    expect(attempts()).toHaveLength(2);
    expect(status().type).toBe("pending");
    expect(actions).not.toContain("engineQueries/engineQueryFailed");
  });

  it("abandons a chain whose wallet was replaced while its command ran", async () => {
    const { store, actions, attempts, request, status, refuseLatest } =
      await loadAutoResume();
    const { browserWalletChanged } = await import("./swapsSlice");

    request();
    store.dispatch(browserWalletChanged());
    request();
    expect(attempts()).toHaveLength(2);

    attempts()[0].reject(new Error(WALLET_REPLACEMENT_REFUSAL));
    await settle();
    await vi.advanceTimersByTimeAsync(120_000);
    await settle();

    expect(attempts()).toHaveLength(2);
    await refuseLatest();
    await vi.advanceTimersByTimeAsync(500);
    await settle();
    expect(attempts()).toHaveLength(3);
    expect(status().type).toBe("pending");
    expect(actions).not.toContain("engineQueries/engineQueryFailed");
  });

  it("stops at an engine that died while its command ran and reports why", async () => {
    const { attempts, request, status, engineDies } = await loadAutoResume();

    request();
    await engineDies();
    attempts()[0].reject(
      new Error("the engine stopped before resume_all_swaps finished"),
    );
    await settle();

    expect(status()).toEqual({
      type: "failed",
      error: "the engine stopped before resume_all_swaps finished",
    });
    await vi.advanceTimersByTimeAsync(120_000);
    await settle();
    expect(attempts()).toHaveLength(1);
  });

  it("stops at an engine that died during its wait and reports the refusal", async () => {
    const { attempts, request, status, refuseLatest, engineDies } =
      await loadAutoResume();

    request();
    await settle();
    await refuseLatest();
    await engineDies();
    await settle();

    expect(status()).toEqual({
      type: "failed",
      error: WALLET_REPLACEMENT_REFUSAL,
    });
    await vi.advanceTimersByTimeAsync(120_000);
    await settle();
    expect(attempts()).toHaveLength(1);
  });
});

describe("the follow-up work of engine events", () => {
  const wallet = {
    fingerprint: "wallet-a",
    address: "tb1qexample",
    network: "testnet",
    peer_id: "12D3KooWexample",
  };

  function syncSummary(count: number): SyncSummary {
    const row = {
      local: {
        type: "Applied",
        content: { authored_here: false, received_remotely: true },
      },
    };
    return {
      type: "Configured",
      content: {
        servers: [],
        startup: {},
        rows: Array.from({ length: count }, () => row),
      },
    } as unknown as SyncSummary;
  }

  async function loadFollowUps(options?: { usesExtension?: boolean }) {
    const loaded = await loadListeners(options);
    const { engineEvent } = await import("@/protocol/engineEvent");
    const emit = (event: EngineEvent) =>
      loaded.store.dispatch(engineEvent(event));
    const cmds = () => loaded.commands().map(({ cmd }) => cmd);
    return { ...loaded, emit, cmds };
  }

  it("opens the wallet, then starts its refreshes and its auto-resume", async () => {
    const { store, listeners, actions, emit, cmds } = await loadFollowUps();
    store.dispatch(listeners.engineQueryWanted("resumableSwaps"));
    actions.length = 0;

    emit({ channelName: "WalletReady", event: wallet });

    expect(
      actions.filter((type) => type !== "engineQueries/engineQueryRequested"),
    ).toEqual([
      "engine/event",
      "swaps/browserWalletChanged",
      "p2p/peerStateCleared",
      "wallet/walletReady",
      "engineQueries/autoResumeRequested",
      "engineQueries/wanted",
      "engineQueries/wanted",
      "engineQueries/wanted",
      "history/pastSwapsReloaded",
      "engineQueries/wanted",
      "engineQueries/wanted",
    ]);
    expect(cmds()).toEqual([
      "list_resumable_swaps",
      "resume_all_swaps",
      "sync_summary",
      "list_resumable_swaps",
      "list_past_swaps",
      "list_wallet_transactions",
      "list_swap_drivers",
    ]);
    expect(store.getState().wallet.wallet).toEqual(wallet);
  });

  it("starts no auto-resume and reads no transactions for a website's wallet", async () => {
    const { actions, emit, cmds } = await loadFollowUps({
      usesExtension: true,
    });

    emit({ channelName: "WalletReady", event: wallet });

    expect(actions).not.toContain("engineQueries/autoResumeRequested");
    expect(cmds()).toEqual([
      "sync_summary",
      "list_resumable_swaps",
      "list_past_swaps",
      "list_swap_drivers",
    ]);
  });

  it.each([
    {
      channelName: "SwapProgress",
      event: { swap_id: "swap", event: { type: "BtcRedeemed" } },
    },
    {
      channelName: "BitcoinWalletStatus",
      event: {
        confirmed_sats: 1,
        pending_sats: 0,
        max_giveable_sats: 0,
        max_giveable_fee_sats: 0,
        chain_height: 7,
        address: "tb1qexample",
      },
    },
  ])(
    "reads the wallet transactions again after $channelName",
    async (event) => {
      const { emit, cmds } = await loadFollowUps();

      emit(event as EngineEvent);

      expect(cmds()).toEqual(["list_wallet_transactions"]);
    },
  );

  it.each(["Completed", "Cancelled", "Failed"])(
    "lists the swaps again when a driver ends as $0",
    async (type) => {
      const { emit, cmds } = await loadFollowUps();

      emit({
        channelName: "SwapDriverTransition",
        event: {
          swap_id: "swap",
          kind: SwapDriverKind.Resume,
          transition: { type, content: { error: "stopped" } },
        },
      } as EngineEvent);

      expect(cmds()).toEqual([
        "list_resumable_swaps",
        "list_past_swaps",
        "list_wallet_transactions",
      ]);
    },
  );

  it.each(["Started", "Running", "WaitingRetry", "Stopping"])(
    "lists nothing when a driver is $0",
    async (type) => {
      const { emit, cmds } = await loadFollowUps();

      emit({
        channelName: "SwapDriverTransition",
        event: {
          swap_id: "swap",
          kind: SwapDriverKind.Resume,
          transition: { type },
        },
      } as EngineEvent);

      expect(cmds()).toEqual([]);
    },
  );

  it("lists and resumes a swap restored from its on-chain backup", async () => {
    const { emit, cmds } = await loadFollowUps();

    emit({ channelName: "ApolloRecovered", event: { swap_ids: ["swap"] } });

    expect(cmds()).toEqual([
      "list_resumable_swaps",
      "list_past_swaps",
      "list_wallet_transactions",
      "resume_all_swaps",
    ]);
  });

  it("lists and resumes only the swap records that a sync server newly sent", async () => {
    const { emit, cmds, sent } = await loadFollowUps();
    const settleAll = async () => {
      for (const command of sent) command.resolve();
      sent.length = 0;
      await settle();
    };
    const listsAndResume = [
      "list_resumable_swaps",
      "list_past_swaps",
      "list_wallet_transactions",
      "resume_all_swaps",
    ];

    emit({ channelName: "SyncSummary", event: syncSummary(0) });
    expect(cmds()).toEqual([]);

    emit({ channelName: "SyncSummary", event: syncSummary(2) });
    expect(cmds()).toEqual(listsAndResume);
    await settleAll();

    emit({ channelName: "SyncSummary", event: syncSummary(2) });
    expect(cmds()).toEqual([]);

    emit({ channelName: "WalletReady", event: wallet });
    await settleAll();
    emit({ channelName: "SyncSummary", event: syncSummary(1) });
    expect(cmds()).toEqual(listsAndResume);
  });
});

describe("bitcoinLockEstimateWanted", () => {
  const entered = (entered_sats: number) => ({
    type: "Entered" as const,
    content: { entered_sats },
  });

  async function loadEstimates() {
    const loaded = await loadListeners();
    const want = (
      purpose: BitcoinLockEstimatePurpose,
      input: BitcoinLockAmountInput,
    ) =>
      loaded.store.dispatch(
        bitcoinLockEstimateWanted({ purpose, input }),
      );
    const estimates = () =>
      loaded.sent.filter(
        ({ command }) => command.cmd === "estimate_bitcoin_lock",
      );
    const status = (purpose: BitcoinLockEstimatePurpose) =>
      loaded.store.getState().bitcoinLock.bitcoinLockEstimateStatus[purpose];
    return { ...loaded, want, estimates, status };
  }

  it("sends only the newest request that waited behind a running one", async () => {
    const { want, estimates, status } = await loadEstimates();
    const { Entered } = BitcoinLockEstimatePurpose;

    want(Entered, entered(1));
    want(Entered, entered(2));
    want(Entered, entered(3));
    expect(estimates()).toHaveLength(1);

    estimates()[0].resolve();
    await settle();
    expect(status(Entered).type).toBe("pending");
    expect(estimates()).toHaveLength(2);
    const newest = estimates()[1].command;
    if (newest.cmd !== "estimate_bitcoin_lock")
      throw new Error("Expected an estimate");
    expect(newest.args.input).toEqual(entered(3));
    expect(status(Entered)).toMatchObject({
      request_id: newest.args.query_id,
    });

    estimates()[1].reject(new Error("The wallet is syncing"));
    await settle();
    expect(status(Entered)).toEqual({
      type: "failed",
      error: "The wallet is syncing",
    });
    expect(estimates()).toHaveLength(2);
  });

  it("runs the estimates of each purpose on their own", async () => {
    const { want, estimates } = await loadEstimates();

    want(BitcoinLockEstimatePurpose.Entered, entered(1));
    want(BitcoinLockEstimatePurpose.Max, {
      type: "Locked",
      content: { lock_sats: 2 },
    });

    expect(estimates().map(({ command }) => command)).toMatchObject([
      { args: { purpose: BitcoinLockEstimatePurpose.Entered } },
      { args: { purpose: BitcoinLockEstimatePurpose.Max } },
    ]);
  });

  it("drops a waiting request after the engine queries stopped", async () => {
    const { store, want, estimates } = await loadEstimates();
    const { engineQueriesStopped } = await import("./engineQueriesSlice");

    want(BitcoinLockEstimatePurpose.Entered, entered(1));
    want(BitcoinLockEstimatePurpose.Entered, entered(2));
    store.dispatch(engineQueriesStopped("The wallet stopped"));
    estimates()[0].reject(new Error("The wallet stopped"));
    await settle();

    expect(estimates()).toHaveLength(1);
  });
});

describe("the automatic setup answers", () => {
  async function loadSetup() {
    const loaded = await loadListeners();
    const { engineEvent } = await import("@/protocol/engineEvent");
    const step = (
      request_id: string,
      step: Extract<EngineEvent, { channelName: "WalletSetup" }>["event"]["step"],
      answered = false,
    ) =>
      loaded.store.dispatch(
        engineEvent({
          channelName: "WalletSetup",
          event: { request_id, answered, step },
        }),
      );
    return { ...loaded, step };
  }

  it("answers a step that asks nothing once, when it arrives", async () => {
    const { step, commands } = await loadSetup();

    step("intro", { type: "Introduction" });
    step("intro", { type: "Introduction" });
    step("choose", { type: "ChooseSeed", content: { wallets: [] } });
    step("new", {
      type: "SeedDetails",
      content: { route: WalletSetupRoute.New, wallets: [] },
    });
    step("new", {
      type: "SeedDetails",
      content: { route: WalletSetupRoute.New, wallets: [] },
    }, true);

    expect(commands()).toEqual([
      {
        cmd: "resolve_setup",
        args: { request_id: "intro", response: { type: "Continue" } },
      },
      {
        cmd: "resolve_setup",
        args: {
          request_id: "new",
          response: { type: "Choice", content: { type: "NewSeed" } },
        },
      },
    ]);
  });

  it("shows why an automatic answer failed", async () => {
    const { store, step, sent } = await loadSetup();

    step("intro", { type: "Introduction" });
    sent[0].reject(new Error("No wallet-setup step is pending under intro"));
    await settle();

    expect(store.getState().wallet.walletSetupError).toBe(
      "No wallet-setup step is pending under intro",
    );
  });
});

describe("the maker subscription", () => {
  async function loadMaker(options?: { usesExtension?: boolean }) {
    const loaded = await loadListeners(options);
    const { engineLoadChanged, extensionConnectionChanged } = await import(
      "./engineSlice"
    );
    const { walletReady } = await import("./walletSlice");
    const makerSlice = await import("./makerSlice");
    const ready = () => {
      loaded.store.dispatch(engineLoadChanged({ phase: "ready" }));
      loaded.store.dispatch(
        walletReady({
          fingerprint: "wallet-a",
          address: "tb1qexample",
          network: "testnet",
          peer_id: "12D3KooWexample",
        }),
      );
    };
    const subscribes = () =>
      loaded.sent.filter(({ command }) => command.cmd === "subscribe_maker");
    const subscription = () =>
      makerSlice.selectMakerSubscription(loaded.store.getState());
    return {
      ...loaded,
      ready,
      subscribes,
      subscription,
      makerSlice,
      connected: () =>
        loaded.store.dispatch(
          extensionConnectionChanged({ state: "connected" }),
        ),
    };
  }

  it("subscribes once to the configured maker when a wallet is open", async () => {
    const { store, ready, subscribes, subscription } = await loadMaker();
    expect(subscribes()).toHaveLength(0);

    ready();
    store.dispatch({ type: "test/other" });
    expect(subscribes()).toHaveLength(1);
    expect(subscription()).toMatchObject({ type: "requested" });

    subscribes()[0].resolve();
    await settle();
    store.dispatch({ type: "test/other" });
    expect(subscribes()).toHaveLength(1);
  });

  it("keeps a failed subscription until a retry, then subscribes again", async () => {
    const { store, ready, subscribes, subscription, makerSlice } =
      await loadMaker();
    ready();
    subscribes()[0].reject(new Error("The maker is offline"));
    await settle();
    store.dispatch({ type: "test/other" });

    expect(subscription()).toMatchObject({
      type: "failed",
      error: "The maker is offline",
    });
    expect(subscribes()).toHaveLength(1);

    store.dispatch(makerSlice.makerSubscriptionRetryRequested());
    expect(subscribes()).toHaveLength(2);
  });

  it("waits for the extension connection on a website", async () => {
    const { ready, subscribes, connected } = await loadMaker({
      usesExtension: true,
    });
    ready();
    expect(subscribes()).toHaveLength(0);

    connected();
    expect(subscribes()).toHaveLength(1);
  });
});
