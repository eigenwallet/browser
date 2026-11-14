import { type Command } from "gui-shared/models";
import { useState } from "react";
import { useBrowserSelector } from "./store";
import { reloadEngine, sendCommand } from "./engine";
import type { BrowserTakerState } from "./browserTakerSlice";
import type { WebsiteStartCommand } from "./extensionProtocol";

export interface EngineState extends Pick<
  BrowserTakerState,
  "wallet" | "bitcoin" | "activeWalletOperation" | "lifecycle"
> {
  run: (command: Command | WebsiteStartCommand) => Promise<void>;
}

export function useEngine(): EngineState {
  const wallet = useBrowserSelector((state) => state.browserTaker.wallet);
  const bitcoin = useBrowserSelector((state) => state.browserTaker.bitcoin);
  const activeWalletOperation = useBrowserSelector(
    (state) => state.browserTaker.activeWalletOperation,
  );
  const lifecycle = useBrowserSelector((state) => state.browserTaker.lifecycle);

  return {
    wallet,
    bitcoin,
    activeWalletOperation,
    lifecycle,
    run: sendCommand,
  };
}

export function useReloadEngine() {
  const [error, setError] = useState<string | null>(null);
  return {
    error,
    reload: () => {
      setError(null);
      reloadEngine().catch((failure: unknown) =>
        setError(failure instanceof Error ? failure.message : String(failure)),
      );
    },
  };
}
