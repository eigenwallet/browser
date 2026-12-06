import {
  createAction,
  createSlice,
  type PayloadAction,
} from "@reduxjs/toolkit";
import type {
  EngineDeath,
  EngineLifecycle,
  EngineLoad,
} from "@/protocol/engineLifecycle";
import type { CrashSnapshot } from "@/engine-client/engineCrashes";

export interface EngineSliceState {
  lifecycle: EngineLifecycle;
  recovery: boolean;
  crashes: CrashSnapshot;
}

const initialState: EngineSliceState = {
  lifecycle: { phase: "downloading" },
  recovery: false,
  crashes: {
    reports: [],
    historyError: null,
    saveError: null,
    unsavedReports: [],
  },
};

export const extensionReconnected = createAction("engine/extensionReconnected");

export const engineSlice = createSlice({
  name: "engine",
  initialState,
  reducers: {
    engineLoadChanged(slice, action: PayloadAction<EngineLoad>) {
      if (slice.lifecycle.phase === "dead") return;
      slice.lifecycle = action.payload;
    },
    engineDeathReceived(slice, action: PayloadAction<EngineDeath>) {
      if (slice.lifecycle.phase === "dead") return;
      slice.lifecycle = {
        phase: "dead",
        death: action.payload,
        wasReady: slice.lifecycle.phase === "ready",
      };
    },
    recoveryModeStarted(slice) {
      slice.recovery = true;
    },
    engineCrashesChanged(slice, action: PayloadAction<CrashSnapshot>) {
      slice.crashes = action.payload;
    },
  },
  selectors: {
    selectEngineLifecycle: (slice) => slice.lifecycle,
    selectRecoveryMode: (slice) => slice.recovery,
    selectEngineCrashes: (slice) => slice.crashes,
  },
});

export const {
  engineLoadChanged,
  engineDeathReceived,
  recoveryModeStarted,
  engineCrashesChanged,
} = engineSlice.actions;

export const {
  selectEngineLifecycle,
  selectRecoveryMode,
  selectEngineCrashes,
} = engineSlice.selectors;
