import { createContext, type ReactNode, useContext } from "react";
import type { SwapState } from "#models/storeModel.ts";

const SwapScopeContext = createContext<SwapState | null>(null);

export function SwapScopeProvider({
  state,
  children,
}: {
  state: SwapState;
  children: ReactNode;
}) {
  return (
    <SwapScopeContext.Provider value={state}>
      {children}
    </SwapScopeContext.Provider>
  );
}

export function useSwapScope(): SwapState | null {
  return useContext(SwapScopeContext);
}
