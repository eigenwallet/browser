import {
  createAction,
  createSelector,
  createSlice,
  type PayloadAction,
} from "@reduxjs/toolkit";
import { SwapDriverKind, type SwapState } from "gui-shared/models";
import { onEngine } from "@/protocol/engineEvent";
import { widgetSnapshotReceived } from "./widgetSnapshot";
import type { SwapSetupErrorView } from "@/protocol/swapSetupErrors";
import {
  browserWalletChanged,
  type BrowserSwapDriver,
  inSetup,
  startFlowSwapId,
  type SwapsState,
} from "./swapsSlice";

export type DismissedSwapCard = { type: "hidden" };

export interface SwapCardsState {
  dismissedCards: Record<string, DismissedSwapCard>;
  expandedCards: Record<string, true>;
  websiteStart: { held: boolean; error: SwapSetupErrorView | null };
  backupReminderVisible: boolean;
  backupReminderShownFor: Record<string, true>;
}

export const PERSISTED_SWAP_CARDS_FIELDS = [
  "dismissedCards",
  "expandedCards",
] as const satisfies readonly (keyof SwapCardsState)[];

export const swapTerminalCardDismissed = createAction<{
  swapId: string;
  terminalId: string | undefined;
}>("swapCards/terminalCardDismissed");

function initialState(): SwapCardsState {
  return {
    dismissedCards: {},
    expandedCards: {},
    websiteStart: { held: false, error: null },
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
      delete slice.expandedCards[action.payload];
    },
    swapCardCollapsedChanged(
      slice,
      action: PayloadAction<{ swapId: string; collapsed: boolean }>,
    ) {
      const { swapId, collapsed } = action.payload;
      if (collapsed) delete slice.expandedCards[swapId];
      else slice.expandedCards[swapId] = true;
    },
    websiteStartHeld(slice, action: PayloadAction<boolean>) {
      slice.websiteStart.held = action.payload;
    },
    swapStartErrorChanged(
      slice,
      action: PayloadAction<SwapSetupErrorView | null>,
    ) {
      slice.websiteStart.error = action.payload;
    },
  },
  extraReducers: (builder) =>
    builder
      .addCase(browserWalletChanged, (slice) => ({
        ...initialState(),
        dismissedCards: slice.dismissedCards,
        expandedCards: slice.expandedCards,
        websiteStart: slice.websiteStart,
      }))
      .addCase(widgetSnapshotReceived, (slice, action) => {
        const { drivers } = action.payload.swaps;
        for (const [swapId, driver] of Object.entries(drivers)) {
          if (driver.phase != null && driver.terminal == null) {
            delete slice.dismissedCards[swapId];
          }
        }
      })
      .addMatcher(onEngine("SwapStart"), (slice, action) => {
        const { step } = action.payload.event;
        if (step.type !== "Approve" || step.content.answer !== false) return;
        const swapId = startFlowSwapId(step);
        slice.dismissedCards[swapId] = { type: "hidden" };
        delete slice.expandedCards[swapId];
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
    selectWebsiteStartHeld: (slice) => slice.websiteStart.held,
    selectWebsiteStartError: (slice) => slice.websiteStart.error,
    selectBackupReminderVisible: (slice) => slice.backupReminderVisible,
    selectSwapCardCollapsed: (slice, swapId: string) =>
      !Object.hasOwn(slice.expandedCards, swapId),
  },
});

export const {
  swapBackupReminderDismissed,
  swapBackupReminderShown,
  swapCardsShown,
  swapCardHidden,
  swapCardCollapsedChanged,
  websiteStartHeld,
  swapStartErrorChanged,
} = swapCardsSlice.actions;

export const {
  selectWebsiteStartHeld,
  selectWebsiteStartError,
  selectBackupReminderVisible,
  selectSwapCardCollapsed,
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
