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
  const [failedAttempts, setFailedAttempts] = useState(0);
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
    walletId,
  ]);
}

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

export function useWalletSyncRecovery({
  engine,
  failed,
  swapRunning,
}: {
  engine: EngineState;
  failed: boolean;
  swapRunning: boolean;
}): void {
  const attemptsRef = useRef(0);
  const [rejectedRequests, setRejectedRequests] = useState(0);
  const walletId = useBrowserSelector(selectOpenWalletId);
  const { activeWalletOperation, run } = engine;
  const engineDied = engine.lifecycle.phase === "dead";

  useEffect(() => {
    const operationInFlight = activeWalletOperation != null;
    if (!failed && !operationInFlight) {
      attemptsRef.current = 0;
    }

    const delay = syncRecoveryDelay({
      failed,
      walletReady: walletId !== null,
      engineDied,
      operationInFlight,
      swapRunning,
      attempts: attemptsRef.current,
    });
    if (delay == null) {
      return;
    }

    const timer = setTimeout(() => {
      attemptsRef.current += 1;
      run({ cmd: "sync_wallet" }).catch((error: unknown) => {
        console.warn("Wallet sync after a failed sync was not started", error);
        setRejectedRequests((requests) => requests + 1);
      });
    }, delay);
    return () => clearTimeout(timer);
  }, [
    activeWalletOperation,
    engineDied,
    failed,
    rejectedRequests,
    run,
    swapRunning,
    walletId,
  ]);
}
