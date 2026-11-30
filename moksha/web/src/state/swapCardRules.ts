import type { Reducer, UnknownAction } from "@reduxjs/toolkit";
import { onEngine } from "@/protocol/engineEvent";
import {
  swapBackupReminderShown,
  swapCardHidden,
  swapCardsShown,
  type SwapCardsState,
  swapTerminalCardDismissed,
  swapTerminalCardRecorded,
} from "./swapCardsSlice";
import {
  endsWithNothingToShow,
  runsStartFlow,
  type SwapsState,
} from "./swapsSlice";

interface CardsSource {
  swaps: SwapsState;
  swapCards: SwapCardsState;
}

export function cardActionOfSwaps(
  previous: CardsSource | undefined,
  next: CardsSource,
  action: UnknownAction,
): UnknownAction | null {
  if (swapTerminalCardDismissed.match(action)) {
    const swapId = action.payload;
    const terminal = next.swaps.drivers[swapId]?.terminal;
    return terminal == null
      ? null
      : swapTerminalCardRecorded({ swapId, terminal });
  }
  if (onEngine("SwapProgress")(action)) {
    const { swap_id, event } = action.payload.event;
    return event.type === "BtcLockPublishInflight" &&
      runsStartFlow(next.swaps, swap_id)
      ? swapBackupReminderShown(swap_id)
      : null;
  }
  if (onEngine("SwapDrivers")(action)) {
    return swapCardsShown(
      action.payload.event
        .map(({ swap_id }) => swap_id)
        .filter((swapId) => next.swaps.drivers[swapId].terminal === null),
    );
  }
  if (onEngine("SwapDriverTransition")(action)) {
    const transition = action.payload.event;
    return endsWithNothingToShow(
      transition,
      previous?.swaps.progress[transition.swap_id],
    )
      ? swapCardHidden(transition.swap_id)
      : null;
  }
  return null;
}

export function withCardsOfSwaps<State extends CardsSource>(
  previous: State | undefined,
  next: State,
  action: UnknownAction,
  swapCardsReducer: Reducer<State["swapCards"]>,
): State {
  const cardAction = cardActionOfSwaps(previous, next, action);
  if (cardAction === null) return next;
  return { ...next, swapCards: swapCardsReducer(next.swapCards, cardAction) };
}
