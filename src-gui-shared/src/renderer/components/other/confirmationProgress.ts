import { useEffect, useState } from "react";

export const BUFFER_CREEP_INTERVAL_MS = 1_000;

export const BUFFER_CREEP_DURATION_MS = 120_000;

export type ConfirmationProgress = {
  value: number;
  valueBuffer: number;
};

export function confirmationProgress(
  confirmations: number,
  target: number,
  elapsedMs: number,
): ConfirmationProgress {
  const clamped = Math.min(Math.max(confirmations, 0), target);
  const value = (clamped / target) * 100;
  const next = (Math.min(clamped + 1, target) / target) * 100;
  const creep = Math.min(Math.max(elapsedMs, 0) / BUFFER_CREEP_DURATION_MS, 1);
  return { value, valueBuffer: value + (next - value) * creep };
}

export function useConfirmationProgress(
  confirmations: number | null,
  target: number,
): ConfirmationProgress | null {
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    const startedAt = Date.now();
    const timer = setInterval(
      () => setElapsedMs(Date.now() - startedAt),
      BUFFER_CREEP_INTERVAL_MS,
    );
    return () => {
      clearInterval(timer);
      setElapsedMs(0);
    };
  }, [confirmations, target]);

  if (!(target > 0)) {
    return null;
  }

  return confirmationProgress(confirmations ?? 0, target, elapsedMs);
}
