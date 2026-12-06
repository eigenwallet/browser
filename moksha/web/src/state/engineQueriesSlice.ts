import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import { onEngine } from "@/protocol/engineEvent";
import {
  engineQueryFailed as failedQuery,
  engineQueryResponseReceived,
  engineQuerySucceeded as succeededQuery,
  failedEngineQuery,
  type EngineQueryStatus,
  idleEngineQuery,
} from "@/protocol/engineQuery";
import { pastSwapsReloaded } from "./historySlice";
import { walletReady } from "./walletSlice";
import { browserWalletChanged, swapDriverQueryStopped } from "./swapsSlice";

export type EngineQueryKey =
  | "resumableSwaps"
  | "pastSwaps"
  | "walletTransactions"
  | "swapDrivers"
  | "autoResume"
  | "syncSummary"
  | "apolloStatus"
  | "memoryUsage"
  | "storageDiagnostics";

export type EngineQueriesState = Record<EngineQueryKey, EngineQueryStatus>;

const STOPPED_QUERIES: readonly EngineQueryKey[] = [
  "resumableSwaps",
  "pastSwaps",
  "walletTransactions",
  "syncSummary",
  "apolloStatus",
  "memoryUsage",
  "storageDiagnostics",
];

const initialState: EngineQueriesState = {
  resumableSwaps: idleEngineQuery(),
  pastSwaps: idleEngineQuery(),
  walletTransactions: idleEngineQuery(),
  swapDrivers: idleEngineQuery(),
  autoResume: idleEngineQuery(),
  syncSummary: idleEngineQuery(),
  apolloStatus: idleEngineQuery(),
  memoryUsage: idleEngineQuery(),
  storageDiagnostics: idleEngineQuery(),
};

const engineQueriesSlice = createSlice({
  name: "engineQueries",
  initialState,
  reducers: {
    engineQueryRequested(
      slice,
      action: PayloadAction<{ key: EngineQueryKey; requestId: string }>,
    ) {
      const { key, requestId } = action.payload;
      slice[key] = {
        type: "pending",
        request_id: requestId,
        response_received: key === "autoResume",
      };
    },
    engineQuerySucceeded(
      slice,
      action: PayloadAction<{
        key: EngineQueryKey;
        requestId: string;
        missingResponseError: string;
      }>,
    ) {
      const { key, requestId, missingResponseError } = action.payload;
      slice[key] = succeededQuery(slice[key], requestId, missingResponseError);
    },
    engineQueryFailed(
      slice,
      action: PayloadAction<{
        key: EngineQueryKey;
        requestId: string;
        error: string;
      }>,
    ) {
      const { key, requestId, error } = action.payload;
      slice[key] = failedQuery(slice[key], {
        request_id: requestId,
        error,
      });
    },
    engineQueriesStopped(slice, action: PayloadAction<string>) {
      for (const key of STOPPED_QUERIES) {
        slice[key] = failedEngineQuery(action.payload);
      }
    },
  },
  extraReducers: (builder) => {
    const responseReceived = (
      slice: EngineQueriesState,
      key: EngineQueryKey,
    ) => {
      slice[key] = engineQueryResponseReceived(slice[key]);
    };
    builder
      .addCase(walletReady, (slice) => {
        slice.resumableSwaps = idleEngineQuery();
        slice.pastSwaps = idleEngineQuery();
        slice.walletTransactions = idleEngineQuery();
        slice.syncSummary = idleEngineQuery();
        slice.apolloStatus = idleEngineQuery();
        slice.storageDiagnostics = idleEngineQuery();
      })
      .addCase(pastSwapsReloaded, (slice) => {
        slice.pastSwaps = idleEngineQuery();
      })
      .addCase(browserWalletChanged, (slice) => {
        slice.swapDrivers = idleEngineQuery();
        slice.autoResume = idleEngineQuery();
      })
      .addCase(swapDriverQueryStopped, (slice, action) => {
        slice.swapDrivers = failedEngineQuery(action.payload);
      })
      .addMatcher(onEngine("ResumableSwaps"), (slice) =>
        responseReceived(slice, "resumableSwaps"),
      )
      .addMatcher(onEngine("PastSwaps"), (slice) =>
        responseReceived(slice, "pastSwaps"),
      )
      .addMatcher(onEngine("WalletTransactions"), (slice) =>
        responseReceived(slice, "walletTransactions"),
      )
      .addMatcher(onEngine("SwapDrivers"), (slice) =>
        responseReceived(slice, "swapDrivers"),
      )
      .addMatcher(onEngine("SyncSummary"), (slice) =>
        responseReceived(slice, "syncSummary"),
      )
      .addMatcher(onEngine("ApolloStatus"), (slice) =>
        responseReceived(slice, "apolloStatus"),
      )
      .addMatcher(onEngine("MemoryUsage"), (slice) =>
        responseReceived(slice, "memoryUsage"),
      )
      .addMatcher(onEngine("StorageDiagnostics"), (slice) =>
        responseReceived(slice, "storageDiagnostics"),
      );
  },
});

export function selectEngineQuery(
  state: { engineQueries: EngineQueriesState },
  key: EngineQueryKey,
): EngineQueryStatus {
  return state.engineQueries[key];
}

export const {
  engineQueryRequested,
  engineQuerySucceeded,
  engineQueryFailed,
  engineQueriesStopped,
} = engineQueriesSlice.actions;

export default engineQueriesSlice.reducer;
