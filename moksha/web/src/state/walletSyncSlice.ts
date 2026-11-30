import { createSlice } from "@reduxjs/toolkit";
import type { ApolloStatus, SyncSummary } from "gui-shared/models";
import { onEngine } from "@/protocol/engineEvent";
import { walletReady } from "./walletSlice";

export interface WalletSyncState {
  syncSummary: SyncSummary | null;
  apolloStatus: ApolloStatus | null;
}

const initialState: WalletSyncState = {
  syncSummary: null,
  apolloStatus: null,
};

export const walletSyncSlice = createSlice({
  name: "walletSync",
  initialState,
  reducers: {},
  extraReducers: (builder) =>
    builder
      .addCase(walletReady, () => initialState)
      .addMatcher(onEngine("SyncSummary"), (slice, action) => {
        slice.syncSummary = action.payload.event;
      })
      .addMatcher(onEngine("ApolloStatus"), (slice, action) => {
        slice.apolloStatus = action.payload.event;
      }),
  selectors: {
    selectSyncSummary: (slice) => slice.syncSummary,
    selectApolloStatus: (slice) => slice.apolloStatus,
  },
});

export const {
  selectSyncSummary,
  selectApolloStatus,
} = walletSyncSlice.selectors;
