import { Alert, AlertTitle, Button } from "@mui/material";
import type { EngineQueryStatus } from "@/protocol/engineQuery";

export function EngineQueryFailureAlert({
  status,
  title,
  onRetry,
  engineDied = false,
}: {
  status: EngineQueryStatus;
  title: string;
  onRetry?: () => void;
  engineDied?: boolean;
}) {
  if (status.type !== "failed" || engineDied) {
    return null;
  }

  return (
    <Alert
      severity="error"
      action={
        onRetry == null ? undefined : (
          <Button color="inherit" size="small" onClick={onRetry}>
            Retry
          </Button>
        )
      }
    >
      <AlertTitle>{title}</AlertTitle>
      {status.error}
    </Alert>
  );
}
