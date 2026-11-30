import type { ReactNode } from "react";
import type { Reducer, UnknownAction } from "@reduxjs/toolkit";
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
