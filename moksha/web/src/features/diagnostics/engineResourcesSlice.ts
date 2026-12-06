import { createSlice } from "@reduxjs/toolkit";
import type { StorageDiagnostics } from "gui-shared/models";
import { onEngine } from "@/protocol/engineEvent";
import { walletReady } from "@/state/walletSlice";

export interface EngineResourcesState {
  memory: MemorySample[];
  storageDiagnostics: StorageDiagnostics | null;
}

export interface MemorySample {
  at: number;
  bytes: number;
}

export const MEMORY_SAMPLES = 100;

const initialState: EngineResourcesState = {
  memory: [],
  storageDiagnostics: null,
};

export const engineResourcesSlice = createSlice({
  name: "engineResources",
  initialState,
  reducers: {},
  extraReducers: (builder) =>
    builder
      .addCase(walletReady, (slice) => {
        slice.storageDiagnostics = null;
      })
      .addMatcher(onEngine("MemoryUsage"), (slice, action) => {
        slice.memory.push({
          at: action.meta.receivedAtMs,
          bytes: action.payload.event.bytes,
        });
        if (slice.memory.length > MEMORY_SAMPLES) {
          slice.memory.splice(0, slice.memory.length - MEMORY_SAMPLES);
        }
      })
      .addMatcher(onEngine("StorageDiagnostics"), (slice, action) => {
        slice.storageDiagnostics = action.payload.event;
      }),
  selectors: {
    selectMemory: (slice) => slice.memory,
    selectStorageDiagnostics: (slice) => slice.storageDiagnostics,
  },
});

export const { selectMemory, selectStorageDiagnostics } =
  engineResourcesSlice.selectors;
