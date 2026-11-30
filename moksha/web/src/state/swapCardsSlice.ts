import {
  createAction,
  createSelector,
  createSlice,
  type PayloadAction,
} from "@reduxjs/toolkit";
import {
  SwapDriverKind,
  type SwapSetupErrorKind,
  type SwapState,
} from "gui-shared/models";
import { onEngine } from "@/protocol/engineEvent";
import { extensionSnapshotReceived } from "./extensionProtocol";
import type { SwapSetupErrorView } from "@/protocol/swapSetupErrors";
import {
  browserWalletChanged,
  type BrowserSwapDriver,
  inSetup,
  startFlowSwapId,
  type SwapsState,
  type TerminalSwapDriverTransition,
} from "./swapsSlice";

export type DismissedSwapCard =
  { type: "hidden" } | { type: "failed"; error: string };

export interface SwapSetupView {
  seenSwapCardIds: string[];
  hiddenGeneration: number;
  revealed: boolean;
  offeredGeneration: number | null;
}

export interface SwapCardsState {
  dismissedCards: Record<string, DismissedSwapCard>;
  swapSetupView: SwapSetupView;
  websiteStart: { held: boolean; error: SwapSetupErrorKind | null };
  backupReminderVisible: boolean;
  backupReminderShownFor: Record<string, true>;
}

export const PERSISTED_SWAP_CARDS_FIELDS = [
  "dismissedCards",
] as const satisfies readonly (keyof SwapCardsState)[];

export const swapTerminalCardDismissed = createAction<string>(
  "swapCards/terminalCardDismissed",
);

function initialState(): SwapCardsState {
  return {
    dismissedCards: {},
    websiteStart: { held: false, error: null },
    swapSetupView: {
      seenSwapCardIds: [],
      hiddenGeneration: 0,
      revealed: false,
      offeredGeneration: null,
    },
    backupReminderVisible: false,
    backupReminderShownFor: {},
  };
}

export const swapCardsSlice = createSlice({
  name: "swapCards",
  initialState: initialState(),
  reducers: {
    swapBackupReminderDismissed(slice) {
      slice.backupReminderVisible = false;
    },
    swapBackupReminderShown(slice, action: PayloadAction<string>) {
      if (Object.hasOwn(slice.backupReminderShownFor, action.payload)) return;
      slice.backupReminderShownFor[action.payload] = true;
      slice.backupReminderVisible = true;
    },
    swapCardsShown(slice, action: PayloadAction<string[]>) {
      for (const swapId of action.payload) delete slice.dismissedCards[swapId];
    },
    swapCardHidden(slice, action: PayloadAction<string>) {
      slice.dismissedCards[action.payload] = { type: "hidden" };
    },
    swapSetupHidden(slice, action: PayloadAction<string[]>) {
      const view = slice.swapSetupView;
      view.seenSwapCardIds = action.payload;
      view.hiddenGeneration += 1;
      view.revealed = false;
    },
    swapSetupRevealed(slice) {
      slice.swapSetupView.revealed = true;
    },
    newSwapOffered(slice, action: PayloadAction<number>) {
      slice.swapSetupView.offeredGeneration = action.payload;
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
    swapTerminalCardRecorded(
      slice,
      action: PayloadAction<{
        swapId: string;
        terminal: TerminalSwapDriverTransition;
      }>,
    ) {
      const { swapId, terminal } = action.payload;
      slice.dismissedCards[swapId] =
        terminal.type === "Failed"
          ? { type: "failed", error: terminal.content.error }
          : { type: "hidden" };
    },
  },
  extraReducers: (builder) =>
    builder
      .addCase(browserWalletChanged, (slice) => ({
        ...initialState(),
        dismissedCards: slice.dismissedCards,
        websiteStart: slice.websiteStart,
      }))
      .addCase(extensionSnapshotReceived, (slice, action) => {
        const { drivers } = action.payload.swaps;
        for (const [swapId, driver] of Object.entries(drivers)) {
          if (driver.phase != null && driver.terminal == null) {
            delete slice.dismissedCards[swapId];
          }
        }
      })
      .addMatcher(onEngine("SwapStart"), (slice, action) => {
        const { step } = action.payload.event;
        if (step.type === "Approve" && step.content.answer === false)
          slice.dismissedCards[startFlowSwapId(step)] = { type: "hidden" };
      })
      .addMatcher(onEngine("SwapDriverTransition"), (slice, action) => {
        const { swap_id, transition } = action.payload.event;
        if (
          transition.type !== "Completed" &&
          transition.type !== "Cancelled" &&
          transition.type !== "Failed"
        )
          delete slice.dismissedCards[swap_id];
      }),
  selectors: {
    selectDismissedCards: (slice) => slice.dismissedCards,
    selectSwapSetupView: (slice) => slice.swapSetupView,
    selectWebsiteStartHeld: (slice) => slice.websiteStart.held,
    selectWebsiteStartError: (slice) => slice.websiteStart.error,
    selectBackupReminderVisible: (slice) => slice.backupReminderVisible,
  },
});

export const {
  swapBackupReminderDismissed,
  swapBackupReminderShown,
  swapCardsShown,
  swapCardHidden,
  swapSetupHidden,
  swapSetupRevealed,
  newSwapOffered,
  websiteStartHeld,
  swapStartErrorChanged,
  swapTerminalCardRecorded,
} = swapCardsSlice.actions;

export const {
  selectDismissedCards,
  selectSwapSetupView,
  selectWebsiteStartHeld,
  selectWebsiteStartError,
  selectBackupReminderVisible,
} = swapCardsSlice.selectors;

interface SwapCardsSource {
  swaps: SwapsState;
  swapCards: SwapCardsState;
}

const selectSwapSurfaceIds = createSelector(
  [
    (state: SwapCardsSource) => state.swaps.startFlows,
    (state: SwapCardsSource) => state.swaps.drivers,
    (state: SwapCardsSource) => state.swaps.progress,
    (state: SwapCardsSource) => state.swapCards.dismissedCards,
  ],
  (startFlows, drivers, progress, dismissedCards): string[] => {
    const preRunIds = new Set(
      Object.values(startFlows)
        .filter(({ request }) => request.step.type !== "Run")
        .map(({ swap_id }) => swap_id),
    );
    const ids = new Set(Object.keys(drivers));
    for (const flow of Object.values(startFlows)) ids.add(flow.swap_id);
    for (const swapId of Object.keys(progress)) ids.add(swapId);

    return [...ids].filter(
      (swapId) => !preRunIds.has(swapId) && dismissedCards[swapId] == null,
    );
  },
);

export const selectStoppedSetups = createSelector(
  [
    selectSwapSurfaceIds,
    (state: SwapCardsSource) => state.swaps.drivers,
    (state: SwapCardsSource) => state.swaps.progress,
  ],
  (ids, drivers, progress): { swapId: string; error: SwapSetupErrorView }[] =>
    ids.flatMap((swapId) => {
      const error = swapSetupError(drivers[swapId], progress[swapId]);
      return error === null ? [] : [{ swapId, error }];
    }),
);

export const selectSwapCardIds = createSelector(
  [selectSwapSurfaceIds, selectStoppedSetups],
  (ids, stoppedSetups): string[] => {
    const stopped = new Set(stoppedSetups.map(({ swapId }) => swapId));
    return ids.filter((swapId) => !stopped.has(swapId));
  },
);

export function selectFirstSwapSetupError(
  state: SwapCardsSource,
): { swapId: string; error: SwapSetupErrorView } | null {
  return selectStoppedSetups(state)[0] ?? null;
}

function swapSetupError(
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
