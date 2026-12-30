import { selectWalletSyncErrors } from "@/features/wallet/walletOperationViews";
import { selectEngineLifecycle } from "@/state/engineSlice";
import type { BrowserRootState } from "@/state/store";
import { selectAnySwapDriverLive } from "@/state/swapsSlice";
import { selectActiveWalletOperation, selectWallet } from "@/state/walletSlice";

export const SYNC_RECOVERY_FIRST_DELAY_MS = 15_000;
export const SYNC_RECOVERY_MAX_DELAY_MS = 3 * 60_000;

export interface SyncRecoveryInput {
  failed: boolean;
  walletReady: boolean;
  engineDied: boolean;
  operationInFlight: boolean;
  swapRunning: boolean;
  attempts: number;
}

export function syncRecoveryDelay({
  failed,
  walletReady,
  engineDied,
  operationInFlight,
  swapRunning,
  attempts,
}: SyncRecoveryInput): number | null {
  if (
    !failed ||
    !walletReady ||
    engineDied ||
    operationInFlight ||
    swapRunning
  ) {
    return null;
  }
  return Math.min(
    SYNC_RECOVERY_FIRST_DELAY_MS * 2 ** attempts,
    SYNC_RECOVERY_MAX_DELAY_MS,
  );
}

export function createSyncRecovery(
  store: {
    getState(): BrowserRootState;
    subscribe(listener: () => void): () => void;
  },
  scan: () => Promise<void>,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let connected = false;
  let pending = false;
  let attempts = 0;
  let walletId: string | undefined;

  function cancel() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }

  function update() {
    const state = store.getState();
    const id = selectWallet(state)?.fingerprint;
    const operationInFlight = selectActiveWalletOperation(state) != null;
    const failed = selectWalletSyncErrors(state).length > 0;
    if (id !== walletId || (!failed && !operationInFlight)) {
      cancel();
      attempts = 0;
      walletId = id;
    }

    if (!failed) {
      cancel();
      return;
    }
    const delay = syncRecoveryDelay({
      failed,
      walletReady: id != null,
      engineDied: selectEngineLifecycle(state).phase === "dead",
      operationInFlight,
      swapRunning: selectAnySwapDriverLive(state),
      attempts,
    });
    if (delay === null) {
      cancel();
      return;
    }
    if (pending || timer !== undefined) return;
    timer = setTimeout(retry, delay);
  }

  async function retry() {
    timer = undefined;
    pending = true;
    attempts++;
    try {
      await scan();
    } catch (error) {
      console.warn("Wallet sync after a failed sync was not started", error);
    } finally {
      pending = false;
      if (connected) update();
    }
  }

  return function onFirstConnection() {
    connected = true;
    const unsubscribe = store.subscribe(update);
    update();
    return () => {
      connected = false;
      unsubscribe();
      cancel();
    };
  };
}
