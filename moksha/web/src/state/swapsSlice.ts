import {
  createSelector,
  createSlice,
  type PayloadAction,
} from "@reduxjs/toolkit";
import {
  SwapDriverKind,
  SwapDriverPhase,
  type LockBitcoinDetails,
  type SwapDriverTransition,
  type SwapDriverTransitionKind,
  type SwapStartProgress,
  type SwapStartRequest,
  type SwapStartStep,
  type SwapState,
} from "gui-shared/models";
import { exhaustiveGuard } from "gui-shared/utils";
import { onEngine } from "@/protocol/engineEvent";

export type TerminalSwapDriverTransition = Extract<
  SwapDriverTransitionKind,
  { type: "Completed" | "Cancelled" | "Failed" | "StoppedBeforeLock" }
>;

export interface BrowserSwapDriver {
  kind: SwapDriverKind;
  flow_id?: string;
  phase: SwapDriverPhase | null;
  terminal: TerminalSwapDriverTransition | null;
  terminalId?: string;
  runId?: string;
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

export interface SwapsState {
  progress: Record<string, SwapState>;
  drivers: Record<string, BrowserSwapDriver>;
  startFlows: Record<string, BrowserStartFlow>;
  startProgress: Record<string, SwapStartProgress>;
  approvedAmounts: Record<string, SwapAmounts>;
  approvedDetails: Record<string, LockBitcoinDetails>;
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

export function endsWithNothingToShow(
  { kind, transition }: SwapDriverTransition,
  progress: SwapState | undefined,
): boolean {
  return (
    kind === SwapDriverKind.Start &&
    (transition.type === "Completed" || transition.type === "Cancelled") &&
    inSetup(progress)
  );
}

export function runsStartFlow(swaps: SwapsState, swapId: string): boolean {
  return Object.values(swaps.startFlows).some(
    (flow) => flow.swap_id === swapId && flow.request.step.type === "Run",
  );
}

export function startFlowSwapId(step: SwapStartStep): string {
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

const initialState: SwapsState = {
  progress: {},
  drivers: {},
  startFlows: {},
  startProgress: {},
  approvedAmounts: {},
  approvedDetails: {},
};

function clearDriverPhases(slice: SwapsState): void {
  for (const driver of Object.values(slice.drivers)) {
    driver.phase = null;
  }
}

function forgetSwap(slice: SwapsState, swapId: string): void {
  delete slice.progress[swapId];
  delete slice.drivers[swapId];
  delete slice.startProgress[swapId];
  delete slice.approvedAmounts[swapId];
  delete slice.approvedDetails[swapId];
}

export const swapsSlice = createSlice({
  name: "swaps",
  initialState,
  reducers: {
    swapDriverPhasesLost(slice) {
      clearDriverPhases(slice);
    },
    swapDriverQueryStopped(slice, _error: PayloadAction<string>) {
      clearDriverPhases(slice);
    },
    browserWalletChanged() {
      return initialState;
    },
  },
  extraReducers: (builder) =>
    builder
      .addMatcher(onEngine("SwapProgress"), (slice, action) => {
        const { swap_id, event } = action.payload.event;
        if (event.type === "BtcLockPublishInflight")
          for (const flow of Object.values(slice.startFlows))
            if (flow.swap_id === swap_id) flow.settled = true;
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
      })
      .addMatcher(onEngine("SwapStartProgress"), (slice, action) => {
        const { swap_id, progress } = action.payload.event;
        slice.startProgress[swap_id] = progress;
      })
      .addMatcher(onEngine("SwapStart"), (slice, action) => {
        const request = action.payload.event;
        const swapId = startFlowSwapId(request.step);

        if (
          request.step.type === "Approve" &&
          request.step.content.answer === false
        ) {
          delete slice.startFlows[request.flow_id];
          forgetSwap(slice, swapId);
          return;
        }

        slice.startFlows[request.flow_id] = { swap_id: swapId, request };
        if (request.step.type !== "Starting")
          delete slice.startProgress[swapId];

        if (request.step.type === "Approve") {
          const { details } = request.step.content;
          slice.approvedAmounts[details.swap_id] = {
            btc_amount: details.btc_lock_amount,
            xmr_amount: details.xmr_receive_amount,
          };
          slice.approvedDetails[details.swap_id] = details;
        }
      })
      .addMatcher(onEngine("SwapDrivers"), (slice, action) => {
        clearDriverPhases(slice);
        for (const snapshot of action.payload.event) {
          slice.drivers[snapshot.swap_id] = {
            kind: snapshot.kind,
            flow_id: snapshot.flow_id,
            phase: snapshot.phase,
            terminal: slice.drivers[snapshot.swap_id]?.terminal ?? null,
            terminalId: slice.drivers[snapshot.swap_id]?.terminalId,
            runId: snapshot.run_id,
          };
        }
      })
      .addMatcher(onEngine("SwapDriverTransition"), (slice, action) => {
        const { swap_id, kind, flow_id, run_id, transition } =
          action.payload.event;

        switch (transition.type) {
          case "Started":
            slice.drivers[swap_id] = {
              kind,
              flow_id,
              phase:
                kind === SwapDriverKind.Start
                  ? SwapDriverPhase.Initiating
                  : SwapDriverPhase.Running,
              terminal: null,
              runId: run_id,
            };
            return;
          case "Running":
            slice.drivers[swap_id] = {
              kind,
              flow_id,
              phase: SwapDriverPhase.Running,
              terminal: null,
              runId: run_id,
            };
            return;
          case "WaitingRetry":
            slice.drivers[swap_id] = {
              kind,
              flow_id,
              phase: SwapDriverPhase.WaitingRetry,
              terminal: null,
              runId: run_id,
            };
            return;
          case "Stopping":
            slice.drivers[swap_id] = {
              kind,
              flow_id,
              phase: SwapDriverPhase.Stopping,
              terminal: null,
              runId: run_id,
            };
            return;
          case "Completed":
          case "Cancelled":
          case "StoppedBeforeLock":
          case "Failed":
            if (kind === SwapDriverKind.Start && flow_id != null) {
              delete slice.startFlows[flow_id];
              delete slice.startProgress[swap_id];
            }
            if (
              endsWithNothingToShow(
                action.payload.event,
                slice.progress[swap_id],
              )
            ) {
              forgetSwap(slice, swap_id);
              return;
            }
            slice.drivers[swap_id] = {
              kind,
              flow_id,
              phase: null,
              terminal: transition,
              terminalId: action.meta.transitionId,
            };
            return;
          default:
            exhaustiveGuard(transition);
        }
      })
      .addMatcher(onEngine("ResumableSwaps"), (slice, action) => {
        for (const entry of action.payload.event) {
          if (entry.type !== "Ready") continue;
          const { swap_id, btc_amount, xmr_amount } = entry.content;
          slice.approvedAmounts[swap_id] ??= { btc_amount, xmr_amount };
        }
      }),
  selectors: {
    selectSwapProgresses: (slice) => slice.progress,
    selectSwapProgress: (slice, swapId: string) =>
      slice.progress[swapId] ?? null,
    selectSwapDrivers: (slice) => slice.drivers,
    selectSwapDriver: (slice, swapId: string) => slice.drivers[swapId] ?? null,
    selectStartFlows: (slice) => slice.startFlows,
    selectStartFlowOfSwap: (slice, swapId: string) =>
      Object.values(slice.startFlows).find((flow) => flow.swap_id === swapId) ??
      null,
    selectApprovedAmounts: (slice) => slice.approvedAmounts,
    selectApprovedDetails: (slice, swapId: string) =>
      slice.approvedDetails[swapId] ?? null,
    selectPreRunStartFlow: (slice) =>
      Object.values(slice.startFlows).find(
        ({ request }) => request.step.type !== "Run",
      ) ?? null,
    selectPreRunStartFlows: createSelector(
      [(slice: SwapsState) => slice.startFlows],
      (startFlows) =>
        Object.values(startFlows).filter(
          ({ request }) => request.step.type !== "Run",
        ),
    ),
    selectSwapStopsBeforeLock: (slice, swapId: string) =>
      Object.values(slice.startFlows).some(
        ({ swap_id, request: { step } }) =>
          swap_id === swapId &&
          (step.type === "Starting" ||
            (step.type === "Approve" && step.content.answer !== true)),
      ),
    selectStartBeforeLock: (slice) =>
      Object.values(slice.startFlows).some((flow) => !flow.settled),
    selectStartConfirming: (slice) =>
      Object.values(slice.startFlows).some(
        (flow) => flow.request.step.type === "Run" && !flow.settled,
      ),
    selectAnySwapDriverLive: (slice) =>
      Object.values(slice.drivers).some((driver) => driver.phase != null),
    selectAnySwapDriverInitiating: (slice) =>
      Object.values(slice.drivers).some(
        (driver) => driver.phase === SwapDriverPhase.Initiating,
      ),
  },
});

export const {
  swapDriverPhasesLost,
  swapDriverQueryStopped,
  browserWalletChanged,
} = swapsSlice.actions;

export const {
  selectSwapProgresses,
  selectSwapProgress,
  selectSwapDrivers,
  selectSwapDriver,
  selectStartFlows,
  selectStartFlowOfSwap,
  selectApprovedAmounts,
  selectApprovedDetails,
  selectPreRunStartFlow,
  selectPreRunStartFlows,
  selectSwapStopsBeforeLock,
  selectStartBeforeLock,
  selectStartConfirming,
  selectAnySwapDriverLive,
  selectAnySwapDriverInitiating,
} = swapsSlice.selectors;
