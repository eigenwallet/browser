import { createSlice } from "@reduxjs/toolkit";
import type {
  PastSwap,
  ResumableSwap,
  UnreadablePastSwap,
  WalletTransaction,
} from "gui-shared/models";
import { onEngine } from "@/protocol/engineEvent";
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
}

const initialState: HistoryState = {
  resumableSwaps: [],
  pastSwaps: [],
  pastSwapsNextOffset: 0,
  walletTransactions: [],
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
      }),
  selectors: {
    selectResumableSwaps: (slice) => slice.resumableSwaps,
    selectPastSwaps: (slice) => slice.pastSwaps,
    selectPastSwapsNextOffset: (slice) => slice.pastSwapsNextOffset,
    selectWalletTransactions: (slice) => slice.walletTransactions,
  },
});

export const { pastSwapsReloaded } = historySlice.actions;

export const {
  selectResumableSwaps,
  selectPastSwaps,
  selectPastSwapsNextOffset,
  selectWalletTransactions,
} = historySlice.selectors;
