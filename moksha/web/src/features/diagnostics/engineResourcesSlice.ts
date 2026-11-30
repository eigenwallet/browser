import { createSlice } from "@reduxjs/toolkit";
import type { MoneroScannerWorkloadStatus } from "gui-shared/models";
import { onEngine } from "@/protocol/engineEvent";

export interface EngineResourcesState {
  memory: MemorySample[];
  moneroScannerWorkload: MoneroScannerWorkloadStatus | null;
}

export interface MemorySample {
  at: number;
  bytes: number;
}

export const MEMORY_SAMPLES = 100;

const initialState: EngineResourcesState = {
  memory: [],
  moneroScannerWorkload: null,
};

export const engineResourcesSlice = createSlice({
  name: "engineResources",
  initialState,
  reducers: {},
  extraReducers: (builder) =>
    builder
      .addMatcher(onEngine("MemoryUsage"), (slice, action) => {
        slice.memory.push({
          at: action.meta.receivedAtMs,
          bytes: action.payload.event.bytes,
        });
        if (slice.memory.length > MEMORY_SAMPLES) {
          slice.memory.splice(0, slice.memory.length - MEMORY_SAMPLES);
        }
      })
      .addMatcher(onEngine("MoneroScannerWorkload"), (slice, action) => {
        slice.moneroScannerWorkload = action.payload.event;
      }),
  selectors: {
    selectMemory: (slice) => slice.memory,
    selectMoneroScannerWorkload: (slice) => slice.moneroScannerWorkload,
  },
});

export const {
  selectMemory,
  selectMoneroScannerWorkload,
} = engineResourcesSlice.selectors;
