import { act, type ReactNode } from "react";
import type { Reducer, UnknownAction } from "@reduxjs/toolkit";
import { expect } from "vitest";
import { swapCardsSlice, type SwapCardsState } from "@/state/swapCardsSlice";
import type { SwapsState } from "@/state/swapsSlice";
import { withCardsOfSwaps } from "@/state/swapCardRules";

export const displayComponents = {
  SatsAmount: ({ amount }: { amount: number }) => <span>{amount} sats</span>,
  PiconeroAmount: ({ amount }: { amount: number }) => (
    <span>{amount} piconero</span>
  ),
  BitcoinIcon: () => null,
  MoneroIcon: () => null,
  ClickToCopy: ({ children }: { children: ReactNode }) => <>{children}</>,
};

export async function untilDialogGone() {
  for (
    let wait = 0;
    wait < 20 && document.querySelector('[role="dialog"]') !== null;
    wait += 1
  )
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
}

export function withCardRules<
  State extends { swaps: SwapsState; swapCards: SwapCardsState },
  Preloaded,
>(
  combined: Reducer<State, UnknownAction, Preloaded>,
): Reducer<State, UnknownAction, Preloaded> {
  return (state, action) =>
    withCardsOfSwaps(
      state as State | undefined,
      combined(state, action),
      action,
      swapCardsSlice.reducer,
    );
}
