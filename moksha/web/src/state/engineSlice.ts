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

export type ExtensionConnectionState =
  | "checking"
  | "unavailable"
  | "permission_required"
  | "wallet_closed"
  | "connecting"
  | "connected"
  | "engine_stopped"
  | "error"
  | "update_required";
export type ExtensionUpdate = { installed: string; expected: string };
export type ExtensionConnection = {
  state: ExtensionConnectionState;
  detail?: string;
  update?: ExtensionUpdate;
};

export interface EngineSliceState {
  lifecycle: EngineLifecycle;
  extensionReviews: number;
  extensionConnection: ExtensionConnection;
  recovery: boolean;
  crashes: CrashSnapshot;
}

const initialState: EngineSliceState = {
  lifecycle: { phase: "downloading", loaded: 0, total: null },
  extensionReviews: 0,
  extensionConnection: { state: "checking" },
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
    extensionReviewSent(slice) {
      slice.extensionReviews += 1;
    },
    extensionReviewAnswered(slice) {
      slice.extensionReviews -= 1;
    },
    extensionConnectionChanged(
      slice,
      action: PayloadAction<ExtensionConnection>,
    ) {
      slice.extensionConnection = action.payload;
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
    selectExtensionReviews: (slice) => slice.extensionReviews,
    selectExtensionConnection: (slice) => slice.extensionConnection,
    selectRecoveryMode: (slice) => slice.recovery,
    selectEngineCrashes: (slice) => slice.crashes,
  },
});

export const {
  engineLoadChanged,
  engineDeathReceived,
  extensionReviewSent,
  extensionReviewAnswered,
  extensionConnectionChanged,
  recoveryModeStarted,
  engineCrashesChanged,
} = engineSlice.actions;

export const {
  selectEngineLifecycle,
  selectExtensionReviews,
  selectExtensionConnection,
  selectRecoveryMode,
  selectEngineCrashes,
} = engineSlice.selectors;
