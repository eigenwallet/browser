import { createSelector, createSlice, original } from "@reduxjs/toolkit";
import equal from "fast-deep-equal";
import type {
  PastSwap,
  ResumableSwap,
  UnreadablePastSwap,
  WalletTransaction,
} from "gui-shared/models";
import { onEngine } from "@/protocol/engineEvent";
import type { EngineQueriesState } from "./engineQueriesSlice";
import { selectAnySwapDriverLive, type SwapsState } from "./swapsSlice";
import { walletReady } from "./walletSlice";

type WalletOnly = "monero_receive_address" | "states";
export type PagePastSwap = Omit<PastSwap, WalletOnly> &
  Partial<Pick<PastSwap, WalletOnly>>;

export type PagePastSwapRow =
  | { type: "Readable"; content: PagePastSwap }
  | { type: "Unreadable"; content: UnreadablePastSwap };

interface PastSwapsState {
  rows: PagePastSwapRow[];
  reloadPending: boolean;
  nextOffset: number | undefined;
}

const firstPage: PastSwapsState = {
  rows: [],
  nextOffset: 0,
  reloadPending: false,
};

export const pastSwapsSlice = createSlice({
  name: "pastSwaps",
  initialState: firstPage,
  reducers: {
    pastSwapsInvalidated(slice) {
      slice.reloadPending = true;
    },
    pastSwapsReloaded: () => firstPage,
  },
  extraReducers: (builder) =>
    builder
      .addCase(walletReady, () => firstPage)
      .addMatcher(onEngine("PastSwaps"), (slice, action) => {
        if (slice.reloadPending) return;
        const page = action.payload.event;
        if (page.offset === 0) {
          slice.rows = page.swaps;
        } else {
          const incoming = new Set(page.swaps.map((row) => row.content.swap_id));
          const prefix = original(slice)?.rows ?? slice.rows;
          if (prefix.some((row) => incoming.has(row.content.swap_id))) {
            slice.reloadPending = true;
            return;
          }
          slice.rows.push(...page.swaps);
        }
        slice.nextOffset = page.next_offset;
      }),
  selectors: {
    selectPastSwaps: (slice) => slice.rows,
    selectPastSwapsNextOffset: (slice) => slice.nextOffset,
  },
});

export const { pastSwapsInvalidated, pastSwapsReloaded } = pastSwapsSlice.actions;
export const { selectPastSwaps, selectPastSwapsNextOffset } =
  pastSwapsSlice.selectors;

export interface HistoryState {
  resumableSwaps: ResumableSwap[];
  walletTransactions: WalletTransaction[];
  resumableSwapsRead: boolean;
  walletTransactionsRead: boolean;
}

const initialState: HistoryState = {
  resumableSwaps: [],
  walletTransactions: [],
  resumableSwapsRead: false,
  walletTransactionsRead: false,
};

export const historySlice = createSlice({
  name: "history",
  initialState,
  reducers: {},
  extraReducers: (builder) =>
    builder
      .addCase(walletReady, () => initialState)
      .addMatcher(onEngine("ResumableSwaps"), (slice, action) => {
        const swaps = action.payload.event;
        if (!equal(original(slice)?.resumableSwaps, swaps)) {
          slice.resumableSwaps = swaps;
        }
        slice.resumableSwapsRead = true;
      })
      .addMatcher(onEngine("WalletTransactions"), (slice, action) => {
        const transactions = action.payload.event;
        if (!equal(original(slice)?.walletTransactions, transactions)) {
          slice.walletTransactions = transactions;
        }
        slice.walletTransactionsRead = true;
      }),
  selectors: {
    selectResumableSwaps: (slice) => slice.resumableSwaps,
    selectWalletTransactions: (slice) => slice.walletTransactions,
    selectSwapListsRead: (slice) =>
      slice.resumableSwapsRead && slice.walletTransactionsRead,
  },
});

export const { selectResumableSwaps, selectWalletTransactions } =
  historySlice.selectors;
const { selectSwapListsRead } = historySlice.selectors;

interface NoSwapSource {
  history: HistoryState;
  swaps: SwapsState;
  engineQueries: EngineQueriesState;
}

export const selectNoSwapStarted = createSelector(
  [
    selectSwapListsRead,
    (state: NoSwapSource) => state.engineQueries.resumableSwaps.type,
    (state: NoSwapSource) => state.engineQueries.walletTransactions.type,
    selectAnySwapDriverLive,
    selectResumableSwaps,
    selectWalletTransactions,
  ],
  (
    swapListsRead,
    resumableSwapsQuery,
    walletTransactionsQuery,
    anySwapDriverLive,
    resumableSwaps,
    walletTransactions,
  ): boolean => {
    if (!swapListsRead) return false;
    if (resumableSwapsQuery === "failed") return false;
    if (walletTransactionsQuery === "failed") return false;
    return (
      !anySwapDriverLive &&
      resumableSwaps.length === 0 &&
      !walletTransactions.some((transaction) => transaction.swap != null)
    );
  },
);
