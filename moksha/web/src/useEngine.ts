import { type Command } from "gui-shared/models";
import { useBrowserSelector } from "./store";
import { sendCommand } from "./engine";
import type { BrowserTakerState } from "./browserTakerSlice";

export interface EngineState
  extends Pick<
    BrowserTakerState,
    "wallet" | "bitcoin" | "activeWalletOperation" | "load" | "died"
  > {
  run: (command: Command) => Promise<void>;
}

export function useEngine(): EngineState {
  const wallet = useBrowserSelector((state) => state.browserTaker.wallet);
  const bitcoin = useBrowserSelector((state) => state.browserTaker.bitcoin);
  const activeWalletOperation = useBrowserSelector(
    (state) => state.browserTaker.activeWalletOperation,
  );
  const load = useBrowserSelector((state) => state.browserTaker.load);
  const died = useBrowserSelector((state) => state.browserTaker.died);

  return {
    wallet,
    bitcoin,
    activeWalletOperation,
    load,
    died,
    run: sendCommand,
  };
}
