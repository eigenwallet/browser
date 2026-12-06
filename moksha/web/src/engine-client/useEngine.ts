import { type Command } from "gui-shared/models";
import { useState } from "react";
import { useBrowserSelector } from "@/state/store";
import { reloadEngine, sendCommand } from "./engine";
import {
  type EngineSliceState,
  selectEngineLifecycle,
} from "@/state/engineSlice";
import type { WalletState } from "@/state/walletSlice";
import type { WebsiteStartCommand } from "@/state/extensionProtocol";
import {
  selectActiveWalletOperation,
  selectWalletOpen,
} from "@/state/walletSlice";

export interface EngineState
  extends Pick<WalletState, "activeWalletOperation">,
    Pick<EngineSliceState, "lifecycle"> {
  walletOpen: boolean;
  run: (command: Command | WebsiteStartCommand) => Promise<void>;
}

export function useEngine(): EngineState {
  const walletOpen = useBrowserSelector(selectWalletOpen);
  const activeWalletOperation = useBrowserSelector(selectActiveWalletOperation);
  const lifecycle = useBrowserSelector(selectEngineLifecycle);

  return {
    walletOpen,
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
