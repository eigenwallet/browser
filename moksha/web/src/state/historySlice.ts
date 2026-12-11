import { createSelector, createSlice } from "@reduxjs/toolkit";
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

export interface HistoryState {
  resumableSwaps: ResumableSwap[];
  pastSwaps: PagePastSwapRow[];
  pastSwapsNextOffset: number | undefined;
  walletTransactions: WalletTransaction[];
  resumableSwapsRead: boolean;
  walletTransactionsRead: boolean;
}

const initialState: HistoryState = {
  resumableSwaps: [],
  pastSwaps: [],
  pastSwapsNextOffset: 0,
  walletTransactions: [],
  resumableSwapsRead: false,
  walletTransactionsRead: false,
};

export const historySlice = createSlice({
  name: "history",
  initialState,
  reducers: {
    pastSwapsReloaded(slice) {
      slice.pastSwaps = [];
      slice.pastSwapsNextOffset = 0;
    },
  },
  extraReducers: (builder) =>
    builder
      .addCase(walletReady, () => initialState)
      .addMatcher(onEngine("ResumableSwaps"), (slice, action) => {
        slice.resumableSwaps = action.payload.event;
        slice.resumableSwapsRead = true;
      })
      .addMatcher(onEngine("PastSwaps"), (slice, action) => {
        const page = action.payload.event;
        if (page.offset === 0) {
          slice.pastSwaps = page.swaps;
        } else {
          slice.pastSwaps.push(...page.swaps);
        }
        slice.pastSwapsNextOffset = page.next_offset;
      })
      .addMatcher(onEngine("WalletTransactions"), (slice, action) => {
        slice.walletTransactions = action.payload.event;
        slice.walletTransactionsRead = true;
      }),
  selectors: {
    selectResumableSwaps: (slice) => slice.resumableSwaps,
    selectPastSwaps: (slice) => slice.pastSwaps,
    selectPastSwapsNextOffset: (slice) => slice.pastSwapsNextOffset,
    selectWalletTransactions: (slice) => slice.walletTransactions,
    selectSwapListsRead: (slice) =>
      slice.resumableSwapsRead && slice.walletTransactionsRead,
  },
});

export const { pastSwapsReloaded } = historySlice.actions;

export const {
  selectResumableSwaps,
  selectPastSwaps,
  selectPastSwapsNextOffset,
  selectWalletTransactions,
} = historySlice.selectors;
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
