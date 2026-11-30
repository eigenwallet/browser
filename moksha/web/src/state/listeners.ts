import {
  createAction,
  createListenerMiddleware,
  isAnyOf,
  type ListenerEffectAPI,
} from "@reduxjs/toolkit";
import type {
  BitcoinLockAmountInput,
  BitcoinLockEstimatePurpose,
  Command,
  SwapDriverTransition,
  SyncSummary,
} from "gui-shared/models";
import { peerStateCleared } from "gui-shared/store";
import { onEngine } from "@/protocol/engineEvent";
import type { AppDispatch, BrowserRootState } from "./store";
import {
  engineQueryFailed,
  engineQueryRequested,
  engineQuerySucceeded,
  type EngineQueryKey,
  selectEngineQuery,
} from "./engineQueriesSlice";
import { pastSwapsReloaded, selectPastSwapsNextOffset } from "./historySlice";
import {
  selectEngineLifecycle,
  selectExtensionConnection,
  selectRecoveryMode,
} from "./engineSlice";
import { selectEndpoints, selectMoneroNodes } from "./browserSettingsSlice";
import {
  makerDialAddresses,
  makerQuoteUrl,
  makerSubscriptionCommandCompleted,
  makerSubscriptionFailed,
  makerSubscriptionRequested,
  selectMakerSubscription,
} from "./makerSlice";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";
import { browserWalletChanged } from "./swapsSlice";
import {
  automaticSetupAnswer,
  selectWallet,
  selectWalletSetup,
  walletReady,
  walletSetupFailed,
} from "./walletSlice";
import {
  bitcoinLockEstimateFailed,
  bitcoinLockEstimateRequested,
  bitcoinLockEstimateSucceeded,
  bitcoinLockEstimateWanted,
  selectBitcoinLockEstimateStatus,
} from "./bitcoinLockSlice";

let reportListenerError: ((error: unknown) => void) | null = null;

export const listenerMiddleware = createListenerMiddleware({
  onError: (error) => {
    if (reportListenerError === null) throw error;
    reportListenerError(error);
  },
});

export const startAppListening = listenerMiddleware.startListening.withTypes<
  BrowserRootState,
  AppDispatch
>();

export interface ListenerEngine {
  sendCommand(command: Command): Promise<void>;
  clearCrashes(): void;
  usesExtension: boolean;
}

type RefreshedQuery = Exclude<EngineQueryKey, "autoResume">;

export const engineQueryWanted = createAction<RefreshedQuery>(
  "engineQueries/wanted",
);

export const olderPastSwapsWanted = createAction(
  "history/olderPastSwapsWanted",
);

export const autoResumeRequested = createAction(
  "engineQueries/autoResumeRequested",
);

export const engineCrashesClearWanted = createAction(
  "engine/crashesClearWanted",
);

type ListenerApi = Pick<
  ListenerEffectAPI<BrowserRootState, AppDispatch>,
  "getState" | "dispatch"
>;

const PAST_SWAPS_PAGE_SIZE = 10;

const BOUNDED_QUERIES: Record<
  Exclude<RefreshedQuery, "pastSwaps" | "walletTransactions">,
  { command: Command; missingResponseError: string }
> = {
  memoryUsage: {
    command: { cmd: "memory_usage" },
    missingResponseError:
      "The engine completed the memory query without returning a sample",
  },
  apolloStatus: {
    command: { cmd: "apollo_status" },
    missingResponseError:
      "The engine completed the backup query without returning a status",
  },
  moneroScannerWorkload: {
    command: { cmd: "monero_scanner_workload" },
    missingResponseError:
      "The engine completed the scanner query without returning a workload",
  },
  syncSummary: {
    command: { cmd: "sync_summary" },
    missingResponseError:
      "The engine completed the synchronization query without returning a summary",
  },
  swapDrivers: {
    command: { cmd: "list_swap_drivers" },
    missingResponseError:
      "The engine completed the swap-driver query without returning a registry",
  },
  resumableSwaps: {
    command: { cmd: "list_resumable_swaps" },
    missingResponseError:
      "The engine completed the resumable-swap query without returning a list",
  },
};

export function startEngineListeners(
  engine: ListenerEngine,
  onError: (error: unknown) => void,
): void {
  reportListenerError = onError;
  startQueryListeners(engine);
  startAutoResumeListener(engine);
  startFollowUpListeners(engine);
  startEstimateListener(engine);
  startSetupAnswerListener(engine);
  if (import.meta.env.VITE_FIREFOX_EXTENSION !== true)
    startMakerSubscriptionListener(engine);
  startAppListening({
    actionCreator: engineCrashesClearWanted,
    effect: () => engine.clearCrashes(),
  });
}

function startQueryListeners(engine: ListenerEngine): void {
  let walletTransactionsStale = false;

  async function readWalletTransactions(api: ListenerApi): Promise<void> {
    if (engine.usesExtension) return;
    if (
      selectEngineQuery(api.getState(), "walletTransactions").type === "pending"
    ) {
      walletTransactionsStale = true;
      return;
    }

    walletTransactionsStale = false;
    try {
      await runEngineQuery(
        engine,
        api,
        "walletTransactions",
        { cmd: "list_wallet_transactions" },
        "The engine completed the wallet-transaction query without returning a list",
      );
    } finally {
      if (walletTransactionsStale) void readWalletTransactions(api);
    }
  }

  async function reloadPastSwaps(api: ListenerApi): Promise<void> {
    if (selectEngineQuery(api.getState(), "pastSwaps").type === "pending") {
      return;
    }

    api.dispatch(pastSwapsReloaded());
    await loadPastSwapsPage(api, 0);
  }

  async function loadOlderPastSwaps(api: ListenerApi): Promise<void> {
    const pastSwapsNextOffset = selectPastSwapsNextOffset(api.getState());
    if (pastSwapsNextOffset == null) {
      return;
    }

    await loadPastSwapsPage(api, pastSwapsNextOffset);
  }

  async function loadPastSwapsPage(
    api: ListenerApi,
    offset: number,
  ): Promise<void> {
    await runEngineQuery(
      engine,
      api,
      "pastSwaps",
      { cmd: "list_past_swaps", args: { limit: PAST_SWAPS_PAGE_SIZE, offset } },
      "The engine completed the past-swap query without returning a page",
    );
    if (selectEngineQuery(api.getState(), "pastSwaps").type === "ready") {
      await loadOlderPastSwaps(api);
    }
  }

  startAppListening({
    actionCreator: engineQueryWanted,
    effect: async ({ payload: key }, api) => {
      if (key === "pastSwaps") return reloadPastSwaps(api);
      if (key === "walletTransactions") return readWalletTransactions(api);
      const { command, missingResponseError } = BOUNDED_QUERIES[key];
      await runEngineQuery(engine, api, key, command, missingResponseError);
    },
  });
  startAppListening({
    actionCreator: olderPastSwapsWanted,
    effect: (_action, api) => loadOlderPastSwaps(api),
  });
}

const isWalletReady = onEngine("WalletReady");
const isApolloRecovered = onEngine("ApolloRecovered");
const isSyncSummary = onEngine("SyncSummary");
const isSwapDriverTransition = onEngine("SwapDriverTransition");
const isSwapProgress = onEngine("SwapProgress");
const isBitcoinWalletStatus = onEngine("BitcoinWalletStatus");
const isWalletSetup = onEngine("WalletSetup");

function endsDriver({ transition }: SwapDriverTransition): boolean {
  return (
    transition.type === "Completed" ||
    transition.type === "Cancelled" ||
    transition.type === "Failed"
  );
}

function remotelyAppliedChanges(summary: SyncSummary): number {
  if (summary.type !== "Configured") return 0;
  return summary.content.rows.filter(
    (row) =>
      row.local.type === "Applied" && row.local.content.received_remotely,
  ).length;
}

function startFollowUpListeners(engine: ListenerEngine): void {
  let remoteChangesSeen = 0;

  const refreshSwapLists = (dispatch: AppDispatch) => {
    dispatch(engineQueryWanted("resumableSwaps"));
    dispatch(engineQueryWanted("pastSwaps"));
    dispatch(engineQueryWanted("walletTransactions"));
  };

  startAppListening({
    matcher: isWalletReady,
    effect: (action, { dispatch }) => {
      remoteChangesSeen = 0;
      dispatch(browserWalletChanged());
      dispatch(peerStateCleared());
      dispatch(walletReady(action.payload.event));
      if (!engine.usesExtension) dispatch(autoResumeRequested());
      dispatch(engineQueryWanted("syncSummary"));
      refreshSwapLists(dispatch);
      dispatch(engineQueryWanted("swapDrivers"));
    },
  });

  startAppListening({
    matcher: isAnyOf(isSwapProgress, isBitcoinWalletStatus),
    effect: (_action, { dispatch }) => {
      dispatch(engineQueryWanted("walletTransactions"));
    },
  });

  startAppListening({
    predicate: (action) =>
      isSwapDriverTransition(action) && endsDriver(action.payload.event),
    effect: (_action, { dispatch }) => refreshSwapLists(dispatch),
  });

  startAppListening({
    matcher: isApolloRecovered,
    effect: (_action, { dispatch }) => {
      refreshSwapLists(dispatch);
      dispatch(autoResumeRequested());
    },
  });

  startAppListening({
    matcher: isSyncSummary,
    effect: (action, { dispatch }) => {
      const applied = remotelyAppliedChanges(action.payload.event);
      if (applied <= remoteChangesSeen) return;
      remoteChangesSeen = applied;
      refreshSwapLists(dispatch);
      dispatch(autoResumeRequested());
    },
  });
}

const AUTO_RESUME_FIRST_RETRY_MS = 500;
const AUTO_RESUME_MAX_RETRY_MS = 30_000;
const AUTO_RESUME_RETRY_MULTIPLIER = 2;

type AutoResumeChain = "live" | "superseded" | "engine-gone";

function autoResumeChain(
  state: BrowserRootState,
  requestId: string,
): AutoResumeChain {
  if (selectEngineLifecycle(state).phase === "dead") {
    return "engine-gone";
  }

  const status = selectEngineQuery(state, "autoResume");
  if (status.type !== "pending" || status.request_id !== requestId) {
    return "superseded";
  }

  return "live";
}

function autoResumeMustStop(
  { getState, dispatch }: ListenerApi,
  requestId: string,
  error: string,
): boolean {
  const chain = autoResumeChain(getState(), requestId);
  if (chain === "live") {
    return false;
  }

  if (chain === "engine-gone") {
    dispatch(engineQueryFailed({ key: "autoResume", requestId, error }));
  }
  return true;
}

function startAutoResumeListener(engine: ListenerEngine): void {
  startAppListening({
    actionCreator: autoResumeRequested,
    effect: async (_action, api) => {
      if (engine.usesExtension || selectRecoveryMode(api.getState())) return;
      if (selectEngineQuery(api.getState(), "autoResume").type === "pending") {
        return;
      }

      const requestId = crypto.randomUUID();
      api.dispatch(engineQueryRequested({ key: "autoResume", requestId }));
      await driveAutoResume(engine, api, requestId);
    },
  });
}

async function driveAutoResume(
  engine: ListenerEngine,
  api: ListenerEffectAPI<BrowserRootState, AppDispatch>,
  requestId: string,
): Promise<void> {
  let retryMs = AUTO_RESUME_FIRST_RETRY_MS;

  for (let attempt = 1; ; attempt += 1) {
    let failure: string;
    try {
      await engine.sendCommand({
        cmd: "resume_all_swaps",
        args: { monero_nodes: selectMoneroNodes(api.getState()) },
      });
      api.dispatch(
        engineQuerySucceeded({
          key: "autoResume",
          requestId,
          missingResponseError:
            "The startup auto-resume command did not complete",
        }),
      );
      return;
    } catch (error: unknown) {
      failure = errorMessage(error);
    }

    if (autoResumeMustStop(api, requestId, failure)) {
      return;
    }

    console.warn(
      `Startup auto-resume attempt ${attempt} failed, retrying in ${retryMs}ms`,
      failure,
    );

    await api.condition(
      (_action, state) => autoResumeChain(state, requestId) !== "live",
      retryMs,
    );
    if (autoResumeMustStop(api, requestId, failure)) {
      return;
    }

    retryMs = Math.min(
      retryMs * AUTO_RESUME_RETRY_MULTIPLIER,
      AUTO_RESUME_MAX_RETRY_MS,
    );
  }
}

function startEstimateListener(engine: ListenerEngine): void {
  type PendingAmountEstimate = {
    requestId: string;
    input: BitcoinLockAmountInput;
  };
  const waitingAmountEstimates = new Map<
    BitcoinLockEstimatePurpose,
    PendingAmountEstimate
  >();
  const runningAmountEstimates = new Set<BitcoinLockEstimatePurpose>();

  async function drainAmountEstimates(
    { getState, dispatch }: ListenerApi,
    purpose: BitcoinLockEstimatePurpose,
  ): Promise<void> {
    try {
      while (waitingAmountEstimates.has(purpose)) {
        const { requestId, input } = waitingAmountEstimates.get(purpose)!;
        waitingAmountEstimates.delete(purpose);
        const status = selectBitcoinLockEstimateStatus(getState(), purpose);
        if (status.type !== "pending" || status.request_id !== requestId)
          continue;
        try {
          await engine.sendCommand({
            cmd: "estimate_bitcoin_lock",
            args: { query_id: requestId, purpose, input },
          });
          dispatch(
            bitcoinLockEstimateSucceeded({ purpose, request_id: requestId }),
          );
        } catch (error) {
          dispatch(
            bitcoinLockEstimateFailed({
              purpose,
              request_id: requestId,
              error: errorMessage(error),
            }),
          );
        }
      }
    } finally {
      runningAmountEstimates.delete(purpose);
    }
  }

  startAppListening({
    actionCreator: bitcoinLockEstimateWanted,
    effect: async ({ payload: { purpose, input } }, api) => {
      const requestId = crypto.randomUUID();
      api.dispatch(
        bitcoinLockEstimateRequested({ purpose, request_id: requestId }),
      );
      waitingAmountEstimates.set(purpose, { requestId, input });
      if (runningAmountEstimates.has(purpose)) return;
      runningAmountEstimates.add(purpose);
      await drainAmountEstimates(api, purpose);
    },
  });
}

function runEngineQuery(
  engine: ListenerEngine,
  { getState, dispatch }: ListenerApi,
  key: EngineQueryKey,
  command: Command,
  missingResponseError: string,
): Promise<void> {
  if (selectEngineQuery(getState(), key).type === "pending") {
    return Promise.resolve();
  }

  const requestId = crypto.randomUUID();
  dispatch(engineQueryRequested({ key, requestId }));
  return engine.sendCommand(command).then(
    () => {
      dispatch(engineQuerySucceeded({ key, requestId, missingResponseError }));
    },
    (error: unknown) => {
      dispatch(
        engineQueryFailed({ key, requestId, error: errorMessage(error) }),
      );
    },
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function startSetupAnswerListener(engine: ListenerEngine): void {
  startAppListening({
    matcher: isWalletSetup,
    effect: async (action, { dispatch, getOriginalState }) => {
      const request = action.payload.event;
      if (
        request.answered ||
        selectWalletSetup(getOriginalState())?.request_id === request.request_id
      )
        return;
      const response = automaticSetupAnswer(request);
      if (response === null) return;
      try {
        await engine.sendCommand({
          cmd: "resolve_setup",
          args: { request_id: request.request_id, response },
        });
      } catch (error) {
        dispatch(walletSetupFailed(errorMessage(error)));
      }
    },
  });
}

function wantedMakerSubscription(
  state: BrowserRootState,
  engine: ListenerEngine,
): string | null {
  if (
    engine.usesExtension &&
    selectExtensionConnection(state).state !== "connected"
  )
    return null;
  const maker = selectEndpoints(state).maker.trim();
  if (
    maker === "" ||
    selectEngineLifecycle(state).phase !== "ready" ||
    selectWallet(state) == null ||
    selectMakerSubscription(state)?.maker === maker
  )
    return null;
  return maker;
}

function startMakerSubscriptionListener(engine: ListenerEngine): void {
  startAppListening({
    predicate: (_action, state) =>
      wantedMakerSubscription(state, engine) !== null,
    effect: async (_action, { getState, dispatch }) => {
      const maker = wantedMakerSubscription(getState(), engine);
      if (maker === null) return;
      const requestId = crypto.randomUUID();
      const request = engine.sendCommand({
        cmd: "subscribe_maker",
        args: {
          maker: makerDialAddresses(BUILD_NETWORK),
          quote_url: makerQuoteUrl(BUILD_NETWORK),
        },
      });
      dispatch(makerSubscriptionRequested({ maker, request_id: requestId }));
      try {
        await request;
        dispatch(
          makerSubscriptionCommandCompleted({ maker, request_id: requestId }),
        );
      } catch (error) {
        dispatch(
          makerSubscriptionFailed({
            maker,
            request_id: requestId,
            error: errorMessage(error),
          }),
        );
      }
    },
  });
}
