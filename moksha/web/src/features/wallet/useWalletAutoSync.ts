import { useEffect, useRef, useState } from "react";
import type { EngineState } from "@/engine-client/useEngine";
import { useBrowserSelector } from "@/state/store";
import { selectOpenWalletId } from "@/state/walletSlice";

export const DEPOSIT_AUTO_SYNC_INTERVAL_MS = 90_000;
export const FORM_AUTO_SYNC_INTERVAL_MS = 3 * 60_000;

export interface AutoSyncInput {
  depositOpen: boolean;
  walletReady: boolean;
  engineDied: boolean;
  operationInFlight: boolean;
  swapRunning: boolean;
  sinceLastSyncMs: number | null;
}

export function nextAutoSyncDelay({
  depositOpen,
  walletReady,
  engineDied,
  operationInFlight,
  swapRunning,
  sinceLastSyncMs,
}: AutoSyncInput): number | null {
  if (!walletReady || engineDied || operationInFlight || swapRunning) {
    return null;
  }

  const interval = depositOpen
    ? DEPOSIT_AUTO_SYNC_INTERVAL_MS
    : FORM_AUTO_SYNC_INTERVAL_MS;
  if (sinceLastSyncMs == null) {
    return depositOpen ? 0 : interval;
  }
  return Math.max(0, interval - sinceLastSyncMs);
}

export function useWalletAutoSync({
  engine,
  depositOpen,
  swapRunning,
}: {
  engine: EngineState;
  depositOpen: boolean;
  swapRunning: boolean;
}): void {
  const walletId = useBrowserSelector(selectOpenWalletId);
  const lastSyncAtRef = useRef<number | null>(null);
  const previousOperationRef = useRef(engine.activeWalletOperation);
  const requestPendingRef = useRef(false);
  const [settledAttempts, setSettledAttempts] = useState(0);
  const { activeWalletOperation, run } = engine;
  const engineDied = engine.lifecycle.phase === "dead";

  useEffect(() => {
    if (previousOperationRef.current != null && activeWalletOperation == null) {
      lastSyncAtRef.current = Date.now();
    }
    previousOperationRef.current = activeWalletOperation;

    const delay = nextAutoSyncDelay({
      depositOpen,
      walletReady: walletId !== null,
      engineDied,
      operationInFlight: activeWalletOperation != null,
      swapRunning,
      sinceLastSyncMs:
        lastSyncAtRef.current == null
          ? null
          : Date.now() - lastSyncAtRef.current,
    });
    if (delay == null) {
      return;
    }

    const timer = setTimeout(() => {
      if (requestPendingRef.current) {
        return;
      }
      requestPendingRef.current = true;
      lastSyncAtRef.current = Date.now();
      run({ cmd: "sync_wallet" })
        .catch((error: unknown) => {
          console.warn("Automatic wallet sync failed", error);
        })
        .finally(() => {
          requestPendingRef.current = false;
          setSettledAttempts((attempts) => attempts + 1);
        });
    }, delay);
    return () => clearTimeout(timer);
  }, [
    activeWalletOperation,
    depositOpen,
    engineDied,
    settledAttempts,
    run,
    swapRunning,
    walletId,
  ]);
}
