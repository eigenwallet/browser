import { useEffect, useRef, useState } from "react";
import type { EngineState } from "./useEngine";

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
  const lastSyncAtRef = useRef<number | null>(null);
  const previousOperationRef = useRef(engine.activeWalletOperation);
  const requestPendingRef = useRef(false);
  const [failedAttempts, setFailedAttempts] = useState(0);
  const { activeWalletOperation, wallet, run } = engine;
  const engineDied = engine.lifecycle.phase === "dead";

  useEffect(() => {
    if (previousOperationRef.current != null && activeWalletOperation == null) {
      lastSyncAtRef.current = Date.now();
    }
    previousOperationRef.current = activeWalletOperation;

    const delay = nextAutoSyncDelay({
      depositOpen,
      walletReady: wallet != null,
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
          setFailedAttempts((attempts) => attempts + 1);
        })
        .finally(() => {
          requestPendingRef.current = false;
        });
    }, delay);
    return () => clearTimeout(timer);
  }, [
    activeWalletOperation,
    depositOpen,
    engineDied,
    failedAttempts,
    run,
    swapRunning,
    wallet,
  ]);
}
