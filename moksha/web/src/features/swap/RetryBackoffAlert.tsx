import { Alert, AlertTitle, Box } from "@mui/material";
import {
  retryDeadlineMs,
  SwapDriverPhase,
  type SwapState,
} from "gui-shared/models";
import { startTransition } from "react";
import type { BrowserSwapDriver } from "@/state/swapsSlice";
import { useCountdown } from "@/shared/lib/useNow";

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

function retryAlertHandlers(onResume: () => void) {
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

export default function RetryBackoffAlert({
  deadlineMs,
  pending,
  error,
  onResume,
}: {
  deadlineMs: number;
  pending: boolean;
  error: string | null;
  onResume?: () => void;
}) {
  const secondsLeft = useCountdown(deadlineMs);

  function resumeNow() {
    if (!onResume || pending) {
      return;
    }
    startTransition(onResume);
  }

  return (
    <Alert
      severity="warning"
      variant="filled"
      role={onResume ? "button" : "alert"}
      tabIndex={onResume ? 0 : undefined}
      data-testid="swap-retry-alert"
      {...(onResume && retryAlertHandlers(resumeNow))}
      sx={{ cursor: pending ? "wait" : onResume ? "pointer" : "auto" }}
    >
      <AlertTitle>Swap encountered an error</AlertTitle>
      {pending
        ? "Resuming now…"
        : `Retrying in ${secondsLeft}s.${onResume ? " Click to resume now." : ""}`}
      {error != null && (
        <Box data-testid="swap-retry-error" sx={{ marginTop: 1 }}>
          {error}
        </Box>
      )}
    </Alert>
  );
}
