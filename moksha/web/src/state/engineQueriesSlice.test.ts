// @vitest-environment jsdom
import {
  type EngineEvent,
  SwapDriverKind,
  SwapDriverPhase,
} from "gui-shared/models";
import { describe, expect, it } from "vitest";
import { engineEvent } from "@/protocol/engineEvent";
import { walletUiStateReceived } from "@/protocol/walletUiProtocol";
import { browserWalletChanged, swapDriverQueryStopped } from "./swapsSlice";
import { pastSwapsReloaded } from "./historySlice";
import { walletReady } from "./walletSlice";
import engineQueriesReducer, {
  engineQueriesStopped,
  engineQueryFailed,
  engineQueryRequested,
  engineQuerySucceeded,
  type EngineQueriesState,
  type EngineQueryKey,
  selectEngineQuery,
} from "./engineQueriesSlice";
import { PRIVATE_ENGINE_ERROR } from "./extensionProtocol";
import { widgetSnapshot, widgetSnapshotReceived } from "./widgetSnapshot";
import { store } from "./store";

const reduce = engineQueriesReducer;
const ALL_KEYS: EngineQueryKey[] = [
  "resumableSwaps",
  "pastSwaps",
  "walletTransactions",
  "swapDrivers",
  "autoResume",
  "syncSummary",
  "apolloStatus",
  "memoryUsage",
  "storageDiagnostics",
];

const QUERIES: { key: EngineQueryKey; response: EngineEvent }[] = [
  {
    key: "resumableSwaps",
    response: { channelName: "ResumableSwaps", event: [] },
  },
  {
    key: "pastSwaps",
    response: { channelName: "PastSwaps", event: { swaps: [], offset: 0 } },
  },
  {
    key: "walletTransactions",
    response: { channelName: "WalletTransactions", event: [] },
  },
  { key: "swapDrivers", response: { channelName: "SwapDrivers", event: [] } },
  {
    key: "syncSummary",
    response: { channelName: "SyncSummary", event: { type: "NotConfigured" } },
  },
  {
    key: "apolloStatus",
    response: { channelName: "ApolloStatus", event: { swaps: [] } },
  },
  {
    key: "memoryUsage",
    response: { channelName: "MemoryUsage", event: { bytes: 1 } },
  },
  {
    key: "storageDiagnostics",
    response: {
      channelName: "StorageDiagnostics",
      event: {
        documents: [],
        restore_journal: { type: "Empty" },
        swap_issues: [],
      },
    },
  },
];

const missing = "no answer";
const initial = reduce(undefined, { type: "init" });
const idle = { type: "idle" };

function pending(keys: EngineQueryKey[]): EngineQueriesState {
  return keys.reduce(
    (state, key) =>
      reduce(state, engineQueryRequested({ key, requestId: `${key}-1` })),
    initial,
  );
}

const newWallet = walletReady({
  fingerprint: "new-wallet",
  address: "new-address",
  network: "testnet",
  peer_id: "new-peer",
});

describe("engineQueriesSlice", () => {
  it("starts every query idle", () => {
    expect(Object.keys(initial).sort()).toEqual([...ALL_KEYS].sort());
    for (const key of ALL_KEYS)
      expect(selectEngineQuery({ engineQueries: initial }, key)).toEqual(idle);
  });

  describe.each(QUERIES)("$key", ({ key, response }) => {
    const requested = engineQueryRequested({ key, requestId: "query-1" });
    const succeeded = engineQuerySucceeded({
      key,
      requestId: "query-1",
      missingResponseError: missing,
    });

    it("is ready after its data event and its completion", () => {
      let state = reduce(undefined, requested);
      expect(state[key]).toEqual({
        type: "pending",
        request_id: "query-1",
        response_received: false,
      });
      state = reduce(state, engineEvent(response));
      state = reduce(state, succeeded);

      expect(state[key]).toEqual({ type: "ready" });
    });

    it("fails a completion without its data event", () => {
      const state = reduce(reduce(undefined, requested), succeeded);

      expect(state[key]).toEqual({ type: "failed", error: missing });
    });

    it("reports a failed query without marking it ready", () => {
      const state = reduce(
        reduce(undefined, requested),
        engineQueryFailed({ key, requestId: "query-1", error: "unavailable" }),
      );

      expect(state[key]).toEqual({ type: "failed", error: "unavailable" });
    });

    it("ignores the outcome of a superseded request", () => {
      let state = reduce(undefined, requested);
      state = reduce(
        state,
        engineQueryRequested({ key, requestId: "query-2" }),
      );
      state = reduce(state, succeeded);
      state = reduce(
        state,
        engineQueryFailed({ key, requestId: "query-1", error: "late" }),
      );

      expect(state[key]).toEqual({
        type: "pending",
        request_id: "query-2",
        response_received: false,
      });
    });

    it("does not touch the other queries", () => {
      const state = reduce(reduce(undefined, requested), engineEvent(response));

      expect({ ...state, [key]: idle }).toEqual(initial);
    });
  });

  it("calls the auto-resume ready on its completion, which has no data event", () => {
    let state = reduce(
      undefined,
      engineQueryRequested({ key: "autoResume", requestId: "resume" }),
    );
    state = reduce(
      state,
      engineQuerySucceeded({
        key: "autoResume",
        requestId: "resume",
        missingResponseError: missing,
      }),
    );

    expect(state.autoResume).toEqual({ type: "ready" });
  });

  it("forgets the queries of the previous wallet when another wallet opens", () => {
    const before = pending(ALL_KEYS);
    const state = reduce(before, newWallet);

    expect(state).toEqual({
      ...before,
      resumableSwaps: idle,
      pastSwaps: idle,
      walletTransactions: idle,
      syncSummary: idle,
      apolloStatus: idle,
      storageDiagnostics: idle,
    });
  });

  it("forgets only the history query when the history reloads", () => {
    const before = pending(ALL_KEYS);
    const state = reduce(before, pastSwapsReloaded());

    expect(state).toEqual({ ...before, pastSwaps: idle });
  });

  it("forgets the driver and auto-resume queries on a wallet change", () => {
    const before = pending(ALL_KEYS);
    const state = reduce(before, browserWalletChanged());

    expect(state).toEqual({ ...before, swapDrivers: idle, autoResume: idle });
  });

  it("fails every query but the drivers and the auto-resume when the engine stops", () => {
    const before = pending(ALL_KEYS);
    const state = reduce(before, engineQueriesStopped("engine gone"));

    const failed = { type: "failed", error: "engine gone" };
    for (const key of ALL_KEYS) {
      if (key === "swapDrivers" || key === "autoResume")
        expect(state[key]).toEqual(before[key]);
      else expect(state[key]).toEqual(failed);
    }
  });

  it("fails only the driver query when the driver query stops", () => {
    const before = pending(ALL_KEYS);
    const state = reduce(before, swapDriverQueryStopped("engine gone"));

    expect(state.swapDrivers).toEqual({ type: "failed", error: "engine gone" });
    expect({ ...state, swapDrivers: before.swapDrivers }).toEqual(before);
  });
});

it("does not leave a stale driver phase live after the registry rejects", () => {
  store.dispatch(
    engineEvent({
      channelName: "SwapDriverTransition",
      event: {
        swap_id: "swap",
        run_id: "run",
        kind: SwapDriverKind.Resume,
        transition: { type: "Started" },
      },
    }),
  );
  store.dispatch(engineQueryRequested({ key: "swapDrivers", requestId: "q" }));
  expect(store.getState().swaps.drivers.swap.phase).toBe(
    SwapDriverPhase.Running,
  );

  store.dispatch(
    engineQueryFailed({
      key: "swapDrivers",
      requestId: "q",
      error: "actor stopped",
    }),
  );

  expect(selectEngineQuery(store.getState(), "swapDrivers")).toEqual({
    type: "failed",
    error: "actor stopped",
  });
  expect(store.getState().swaps.drivers.swap.phase).toBeNull();
});

function runningDriverWithPendingQuery(swapId: string, requestId: string) {
  store.dispatch(
    engineEvent({
      channelName: "SwapDriverTransition",
      event: {
        swap_id: swapId,
        run_id: "run",
        kind: SwapDriverKind.Resume,
        transition: { type: "Started" },
      },
    }),
  );
  store.dispatch(engineQueryRequested({ key: "swapDrivers", requestId }));
  expect(store.getState().swaps.drivers[swapId].phase).toBe(
    SwapDriverPhase.Running,
  );
}

it("does not leave a driver phase live after a registry completion without its snapshot", () => {
  runningDriverWithPendingQuery("swap-without-snapshot", "q-missing");

  store.dispatch(
    engineQuerySucceeded({
      key: "swapDrivers",
      requestId: "q-missing",
      missingResponseError: missing,
    }),
  );

  expect(selectEngineQuery(store.getState(), "swapDrivers")).toEqual({
    type: "failed",
    error: missing,
  });
  expect(
    store.getState().swaps.drivers["swap-without-snapshot"].phase,
  ).toBeNull();
});

it("keeps the driver phase when a superseded registry query fails", () => {
  runningDriverWithPendingQuery("swap-with-stale-failure", "q-current");

  store.dispatch(
    engineQueryFailed({
      key: "swapDrivers",
      requestId: "q-stale",
      error: "late",
    }),
  );

  expect(selectEngineQuery(store.getState(), "swapDrivers").type).toBe(
    "pending",
  );
  expect(store.getState().swaps.drivers["swap-with-stale-failure"].phase).toBe(
    SwapDriverPhase.Running,
  );
});

it("gives a widget the statuses of its swap queries, without the wallet's errors", () => {
  for (const key of ALL_KEYS) {
    store.dispatch(engineQueryRequested({ key, requestId: key }));
    store.dispatch(
      engineQueryFailed({ key, requestId: key, error: `secret ${key}` }),
    );
  }

  const snapshot = widgetSnapshot(store.getState(), {
    makerPeer: "maker-peer",
    ownsSwap: () => true,
    walletToken: () => "token",
    bitcoinRevision: () => 1,
  });

  const failed = { type: "failed", error: PRIVATE_ENGINE_ERROR };
  expect(snapshot.engineQueries).toEqual({ swapDrivers: failed });
  expect(JSON.stringify(snapshot)).not.toContain("secret");

  store.dispatch(walletUiStateReceived({ engineQueries: initial }));
  store.dispatch(widgetSnapshotReceived(snapshot));
  for (const key of Object.keys(snapshot.engineQueries) as EngineQueryKey[])
    expect(selectEngineQuery(store.getState(), key)).toEqual(failed);
  expect(selectEngineQuery(store.getState(), "walletTransactions")).toEqual(
    idle,
  );
});

it("gives a wallet tab the background page's query statuses", () => {
  const owner = reduce(
    undefined,
    engineQueryRequested({ key: "syncSummary", requestId: "sync" }),
  );

  store.dispatch(
    walletUiStateReceived({ engineQueries: JSON.parse(JSON.stringify(owner)) }),
  );

  expect(store.getState().engineQueries).toEqual(owner);
});
