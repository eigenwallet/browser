import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import {
  SwapDriverKind,
  SwapDriverPhase,
  type LockBitcoinDetails,
  type SwapDriverSnapshot,
  type SwapDriverTransition,
  type SwapDriverTransitionKind,
  type SwapSetupErrorKind,
  type SwapStartRequest,
  type SwapStartStep,
  type SwapState,
  type TauriSwapProgressEventWrapper,
} from "gui-shared/models";
import { exhaustiveGuard } from "gui-shared/utils";
import { resumableSwapsReceived } from "./browserTakerSlice";
import { extensionSnapshotReceived } from "./extensionProtocol";
import type { SwapSetupErrorView } from "./swapSetupErrors";
import {
  engineQueryFailed,
  engineQueryResponseReceived,
  engineQuerySucceeded,
  failedEngineQuery,
  type EngineQueryStatus,
  idleEngineQuery,
} from "./engineQuery";

export type TerminalSwapDriverTransition = Extract<
  SwapDriverTransitionKind,
  { type: "Completed" | "Cancelled" | "Failed" | "StoppedBeforeLock" }
>;

export interface BrowserSwapDriver {
  kind: SwapDriverKind;
  flow_id?: string;
  phase: SwapDriverPhase | null;
  terminal: TerminalSwapDriverTransition | null;
}

export type SwapPlaybackAction =
  { type: "none" } | { type: "suspend"; stopping: boolean } | { type: "play" };

export function selectSwapPlaybackAction(
  driver: BrowserSwapDriver | null,
  canResume: boolean,
): SwapPlaybackAction {
  if (driver?.phase != null) {
    return {
      type: "suspend",
      stopping: driver.phase === SwapDriverPhase.Stopping,
    };
  }
  if (canResume && driver?.terminal?.type !== "Completed") {
    return { type: "play" };
  }
  return { type: "none" };
}

export interface SwapAmounts {
  btc_amount: number;
  xmr_amount: number;
}

export interface BrowserStartFlow {
  swap_id: string;
  request: SwapStartRequest;
  settled?: true;
}

export type DismissedSwapCard =
  { type: "hidden" } | { type: "failed"; error: string };

export interface SwapSetupView {
  seenSwapCardIds: string[];
  hiddenGeneration: number;
  revealed: boolean;
  offeredGeneration: number | null;
}

export interface BrowserSwapsState {
  progress: Record<string, SwapState>;
  drivers: Record<string, BrowserSwapDriver>;
  driversStatus: EngineQueryStatus;
  autoResumeStatus: EngineQueryStatus;
  startFlows: Record<string, BrowserStartFlow>;
  dismissedCards: Record<string, DismissedSwapCard>;
  swapSetupView: SwapSetupView;
  websiteStart: { held: boolean; error: SwapSetupErrorKind | null };
  collapsedCards: Record<string, true>;
  approvedAmounts: Record<string, SwapAmounts>;
  approvedDetails: Record<string, LockBitcoinDetails>;
  backupReminderVisible: boolean;
  backupReminderShownFor: Record<string, true>;
}

export const PERSISTED_BROWSER_SWAPS_FIELDS = [
  "dismissedCards",
  "collapsedCards",
] as const satisfies readonly (keyof BrowserSwapsState)[];

export function selectPreRunStartFlow(
  state: BrowserSwapsState,
): BrowserStartFlow | null {
  return (
    Object.values(state.startFlows).find(
      ({ request }) => request.step.type !== "Run",
    ) ?? null
  );
}

function selectSwapSurfaceIds(state: BrowserSwapsState): string[] {
  const preRunIds = new Set(
    Object.values(state.startFlows)
      .filter(({ request }) => request.step.type !== "Run")
      .map(({ swap_id }) => swap_id),
  );
  const ids = new Set(Object.keys(state.drivers));

  for (const flow of Object.values(state.startFlows)) {
    ids.add(flow.swap_id);
  }
  for (const swapId of Object.keys(state.progress)) {
    ids.add(swapId);
  }

  return [...ids].filter(
    (swapId) => !preRunIds.has(swapId) && state.dismissedCards[swapId] == null,
  );
}

export function selectStoppedSetups(
  state: BrowserSwapsState,
): { swapId: string; error: SwapSetupErrorView }[] {
  return selectSwapSurfaceIds(state).flatMap((swapId) => {
    const error = swapSetupError(state.drivers[swapId], state.progress[swapId]);
    return error === null ? [] : [{ swapId, error }];
  });
}

export function selectSwapCardIds(state: BrowserSwapsState): string[] {
  const stopped = new Set(
    selectStoppedSetups(state).map(({ swapId }) => swapId),
  );
  return selectSwapSurfaceIds(state).filter((swapId) => !stopped.has(swapId));
}

export function isDriverEvent(event: SwapState["curr"]): boolean {
  return event.type === "Released" || event.type === "Resuming";
}

export function inSetup(progress: SwapState | null | undefined): boolean {
  if (progress == null) {
    return true;
  }
  const last =
    progress.curr.type === "Released" ? progress.prev : progress.curr;
  return (
    last == null ||
    last.type === "CheckingMoneroNodeConnectivity" ||
    last.type === "SwapSetupInflight"
  );
}

export function selectSwapStopsBeforeLock(
  state: BrowserSwapsState,
  swapId: string,
): boolean {
  return Object.values(state.startFlows).some(
    ({ swap_id, request: { step } }) =>
      swap_id === swapId &&
      (step.type === "Starting" ||
        (step.type === "Approve" && step.content.answer !== true)),
  );
}

export function selectStartBeforeLock(state: BrowserSwapsState): boolean {
  return Object.values(state.startFlows).some((flow) => !flow.settled);
}

export function selectStartConfirming(state: BrowserSwapsState): boolean {
  return Object.values(state.startFlows).some(
    (flow) => flow.request.step.type === "Run" && !flow.settled,
  );
}

export function swapSetupError(
  driver: BrowserSwapDriver | null | undefined,
  progress: SwapState | null | undefined,
): SwapSetupErrorView | null {
  if (driver?.terminal?.type === "StoppedBeforeLock") {
    return { kind: driver.terminal.content.kind, details: null };
  }
  if (
    driver?.kind !== SwapDriverKind.Start ||
    driver.terminal?.type !== "Failed" ||
    !inSetup(progress)
  ) {
    return null;
  }
  const { kind, error } = driver.terminal.content;
  return { kind, details: error };
}

export function selectFirstSwapSetupError(
  state: BrowserSwapsState,
): { swapId: string; error: SwapSetupErrorView } | null {
  return selectStoppedSetups(state)[0] ?? null;
}

export function selectAnySwapDriverLive(state: BrowserSwapsState): boolean {
  return Object.values(state.drivers).some((driver) => driver.phase != null);
}

function initialState(): BrowserSwapsState {
  return {
    progress: {},
    drivers: {},
    driversStatus: idleEngineQuery(),
    autoResumeStatus: idleEngineQuery(),
    startFlows: {},
    dismissedCards: {},
    websiteStart: { held: false, error: null },
    swapSetupView: {
      seenSwapCardIds: [],
      hiddenGeneration: 0,
      revealed: false,
      offeredGeneration: null,
    },
    collapsedCards: {},
    approvedAmounts: {},
    approvedDetails: {},
    backupReminderVisible: false,
    backupReminderShownFor: {},
  };
}

function startFlowSwapId(step: SwapStartStep): string {
  switch (step.type) {
    case "Starting":
    case "Run":
      return step.content.swap_id;
    case "Approve":
      return step.content.details.swap_id;
    default:
      return exhaustiveGuard(step);
  }
}

const browserSwapsSlice = createSlice({
  name: "browserSwaps",
  initialState: initialState(),
  reducers: {
    swapProgressReceived(
      slice,
      action: PayloadAction<TauriSwapProgressEventWrapper>,
    ) {
      const { swap_id, event } = action.payload;
      if (event.type === "BtcLockPublishInflight")
        for (const flow of Object.values(slice.startFlows))
          if (flow.swap_id === swap_id) flow.settled = true;
      if (
        event.type === "BtcLockPublishInflight" &&
        !Object.hasOwn(slice.backupReminderShownFor, swap_id) &&
        Object.values(slice.startFlows).some(
          (flow) =>
            flow.swap_id === swap_id && flow.request.step.type === "Run",
        )
      ) {
        slice.backupReminderShownFor[swap_id] = true;
        slice.backupReminderVisible = true;
      }
      const current = slice.progress[swap_id];
      if (current == null) {
        slice.progress[swap_id] = {
          curr: event,
          prev: null,
          swapId: swap_id,
          quote: event.type === "ReceivedQuote" ? event.content : null,
        };
        return;
      }

      if (event.type === "ReceivedQuote") {
        current.quote = event.content;
      }

      if (!isDriverEvent(current.curr)) {
        current.prev = current.curr;
      }
      current.curr = event;
    },
    swapBackupReminderDismissed(slice) {
      slice.backupReminderVisible = false;
    },
    swapStartStepReceived(slice, action: PayloadAction<SwapStartRequest>) {
      const request = action.payload;
      const swapId = startFlowSwapId(request.step);

      if (
        request.step.type === "Approve" &&
        request.step.content.answer === false
      ) {
        delete slice.startFlows[request.flow_id];
        delete slice.progress[swapId];
        delete slice.drivers[swapId];
        delete slice.approvedAmounts[swapId];
        delete slice.approvedDetails[swapId];
        slice.dismissedCards[swapId] = { type: "hidden" };
        return;
      }

      slice.startFlows[request.flow_id] = {
        swap_id: swapId,
        request,
      };

      if (request.step.type === "Approve") {
        const { details } = request.step.content;
        slice.approvedAmounts[details.swap_id] = {
          btc_amount: details.btc_lock_amount,
          xmr_amount: details.xmr_receive_amount,
        };
        slice.approvedDetails[details.swap_id] = details;
      }
    },
    swapDriversReceived(slice, action: PayloadAction<SwapDriverSnapshot[]>) {
      for (const driver of Object.values(slice.drivers)) {
        driver.phase = null;
      }

      for (const snapshot of action.payload) {
        const existing = slice.drivers[snapshot.swap_id];
        if (existing?.terminal == null) {
          delete slice.dismissedCards[snapshot.swap_id];
        }
        slice.drivers[snapshot.swap_id] = {
          kind: snapshot.kind,
          flow_id: snapshot.flow_id,
          phase: snapshot.phase,
          terminal: existing?.terminal ?? null,
        };
      }
      slice.driversStatus = engineQueryResponseReceived(slice.driversStatus);
    },
    swapDriversRequested(slice, action: PayloadAction<string>) {
      slice.driversStatus = {
        type: "pending",
        request_id: action.payload,
        response_received: false,
      };
    },
    swapDriversSucceeded(slice, action: PayloadAction<string>) {
      const status = engineQuerySucceeded(
        slice.driversStatus,
        action.payload,
        "The engine completed the swap-driver query without returning a registry",
      );
      if (status.type === "failed") {
        for (const driver of Object.values(slice.drivers)) {
          driver.phase = null;
        }
      }
      slice.driversStatus = status;
    },
    swapDriversFailed(
      slice,
      action: PayloadAction<{ request_id: string; error: string }>,
    ) {
      if (
        slice.driversStatus.type !== "pending" ||
        slice.driversStatus.request_id !== action.payload.request_id
      ) {
        return;
      }

      for (const driver of Object.values(slice.drivers)) {
        driver.phase = null;
      }
      slice.driversStatus = engineQueryFailed(
        slice.driversStatus,
        action.payload,
      );
    },
    swapDriverQueryStopped(slice, action: PayloadAction<string>) {
      for (const driver of Object.values(slice.drivers)) {
        driver.phase = null;
      }
      slice.driversStatus = failedEngineQuery(action.payload);
    },
    autoResumeRequested(slice, action: PayloadAction<string>) {
      slice.autoResumeStatus = {
        type: "pending",
        request_id: action.payload,
        response_received: true,
      };
    },
    autoResumeSucceeded(slice, action: PayloadAction<string>) {
      slice.autoResumeStatus = engineQuerySucceeded(
        slice.autoResumeStatus,
        action.payload,
        "The startup auto-resume command did not complete",
      );
    },
    autoResumeFailed(
      slice,
      action: PayloadAction<{ request_id: string; error: string }>,
    ) {
      if (
        slice.autoResumeStatus.type !== "pending" ||
        slice.autoResumeStatus.request_id !== action.payload.request_id
      ) {
        return;
      }
      slice.autoResumeStatus = engineQueryFailed(
        slice.autoResumeStatus,
        action.payload,
      );
    },
    browserWalletChanged(slice) {
      const dismissedCards = { ...slice.dismissedCards };
      const collapsedCards = { ...slice.collapsedCards };
      return {
        ...initialState(),
        dismissedCards,
        collapsedCards,
        websiteStart: slice.websiteStart,
      };
    },
    swapSetupViewSaved(slice, action: PayloadAction<SwapSetupView>) {
      slice.swapSetupView = action.payload;
    },
    websiteStartHeld(slice, action: PayloadAction<boolean>) {
      slice.websiteStart.held = action.payload;
    },
    swapStartErrorChanged(
      slice,
      action: PayloadAction<SwapSetupErrorKind | null>,
    ) {
      slice.websiteStart.error = action.payload;
    },
    swapCardCollapsed(slice, action: PayloadAction<string>) {
      slice.collapsedCards[action.payload] = true;
    },
    swapCardExpanded(slice, action: PayloadAction<string>) {
      delete slice.collapsedCards[action.payload];
    },
    swapTerminalCardDismissed(slice, action: PayloadAction<string>) {
      const terminal = slice.drivers[action.payload]?.terminal;
      if (terminal == null) {
        return;
      }

      slice.dismissedCards[action.payload] =
        terminal.type === "Failed"
          ? { type: "failed", error: terminal.content.error }
          : { type: "hidden" };
    },
    swapDriverTransitionReceived(
      slice,
      action: PayloadAction<SwapDriverTransition>,
    ) {
      const { swap_id, kind, flow_id, transition } = action.payload;

      switch (transition.type) {
        case "Started":
          delete slice.dismissedCards[swap_id];
          slice.drivers[swap_id] = {
            kind,
            flow_id,
            phase:
              kind === SwapDriverKind.Start
                ? SwapDriverPhase.Initiating
                : SwapDriverPhase.Running,
            terminal: null,
          };
          return;
        case "Running":
          delete slice.dismissedCards[swap_id];
          slice.drivers[swap_id] = {
            kind,
            flow_id,
            phase: SwapDriverPhase.Running,
            terminal: null,
          };
          return;
        case "WaitingRetry":
          delete slice.dismissedCards[swap_id];
          slice.drivers[swap_id] = {
            kind,
            flow_id,
            phase: SwapDriverPhase.WaitingRetry,
            terminal: null,
          };
          return;
        case "Stopping":
          delete slice.dismissedCards[swap_id];
          slice.drivers[swap_id] = {
            kind,
            flow_id,
            phase: SwapDriverPhase.Stopping,
            terminal: null,
          };
          return;
        case "Completed":
        case "Cancelled":
        case "StoppedBeforeLock":
        case "Failed":
          if (kind === SwapDriverKind.Start && flow_id != null) {
            delete slice.startFlows[flow_id];
          }
          if (
            kind === SwapDriverKind.Start &&
            transition.type !== "Failed" &&
            transition.type !== "StoppedBeforeLock" &&
            inSetup(slice.progress[swap_id])
          ) {
            delete slice.progress[swap_id];
            delete slice.drivers[swap_id];
            delete slice.approvedAmounts[swap_id];
            delete slice.approvedDetails[swap_id];
            slice.dismissedCards[swap_id] = { type: "hidden" };
            return;
          }
          if (transition.type === "StoppedBeforeLock") {
            delete slice.dismissedCards[swap_id];
          }
          slice.drivers[swap_id] = {
            kind,
            flow_id,
            phase: null,
            terminal: transition,
          };
          return;
        default:
          exhaustiveGuard(transition);
      }
    },
  },
  extraReducers: (builder) => {
    builder.addCase(resumableSwapsReceived, (slice, action) => {
      for (const entry of action.payload) {
        if (entry.type !== "Ready") continue;
        const { swap_id, btc_amount, xmr_amount } = entry.content;
        slice.approvedAmounts[swap_id] ??= { btc_amount, xmr_amount };
      }
    });
    builder.addCase(extensionSnapshotReceived, (slice, action) => {
      const { drivers } = action.payload.browserSwaps;
      for (const [swapId, driver] of Object.entries(drivers)) {
        if (driver.phase != null && driver.terminal == null) {
          delete slice.dismissedCards[swapId];
        }
      }
    });
  },
});

export const {
  swapBackupReminderDismissed,
  swapProgressReceived,
  swapStartStepReceived,
  swapDriversReceived,
  swapDriversRequested,
  swapDriversSucceeded,
  swapDriversFailed,
  swapDriverQueryStopped,
  autoResumeRequested,
  autoResumeSucceeded,
  autoResumeFailed,
  browserWalletChanged,
  swapSetupViewSaved,
  websiteStartHeld,
  swapStartErrorChanged,
  swapCardCollapsed,
  swapCardExpanded,
  swapTerminalCardDismissed,
  swapDriverTransitionReceived,
} = browserSwapsSlice.actions;

export default browserSwapsSlice.reducer;
