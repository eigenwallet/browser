import { Alert, AlertTitle, Box } from "@mui/material";
import {
  retryDeadlineMs,
  SwapDriverPhase,
  type SwapState,
} from "gui-shared/models";
import { useState } from "react";
import type { BrowserSwapDriver } from "./browserSwapsSlice";
import DeadlineCountdown, { secondsUntilDeadline } from "./DeadlineCountdown";

export function activeRetryDeadline(
  state: SwapState | null,
  driver: BrowserSwapDriver | null,
): number | null {
  if (
    state == null ||
    driver?.phase !== SwapDriverPhase.WaitingRetry ||
    driver.terminal != null
  ) {
    return null;
  }
  return retryDeadlineMs(state.curr);
}

export function secondsUntilRetry(deadlineMs: number, nowMs: number): number {
  return secondsUntilDeadline(deadlineMs, nowMs);
}

export function retryAlertHandlers(onResume: () => void) {
  return {
    onClick: onResume,
    onKeyDown: (event: { key: string; preventDefault: () => void }) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onResume();
      }
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function RetryBackoffAlertView({
  secondsLeft,
  pending,
  error,
  onResume,
}: {
  secondsLeft: number;
  pending: boolean;
  error: string | null;
  onResume: () => void;
}) {
  const handlers = retryAlertHandlers(onResume);

  return (
    <Alert
      severity="warning"
      variant="filled"
      role="button"
      tabIndex={0}
      data-testid="swap-retry-alert"
      {...handlers}
      sx={{ cursor: pending ? "wait" : "pointer" }}
    >
      <AlertTitle>Swap encountered an error</AlertTitle>
      {pending
        ? "Resuming now…"
        : `Retrying in ${secondsLeft}s. Click to resume now.`}
      {error != null && (
        <Box data-testid="swap-retry-error" sx={{ marginTop: 1 }}>
          Resume failed: {error}
        </Box>
      )}
    </Alert>
  );
}

export default function RetryBackoffAlert({
  deadlineMs,
  onResume,
}: {
  deadlineMs: number;
  onResume: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function resumeNow() {
    if (pending) {
      return;
    }
    setPending(true);
    setError(null);
    try {
      await onResume();
    } catch (error: unknown) {
      setError(errorMessage(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <DeadlineCountdown deadlineMs={deadlineMs}>
      {(secondsLeft) => (
        <RetryBackoffAlertView
          secondsLeft={secondsLeft}
          pending={pending}
          error={error}
          onResume={() => void resumeNow()}
        />
      )}
    </DeadlineCountdown>
  );
}
