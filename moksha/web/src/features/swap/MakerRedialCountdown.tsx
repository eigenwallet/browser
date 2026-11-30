import { Box, Button, Typography } from "@mui/material";
import { CircularProgressWithSubtitle } from "gui-shared/components";
import { useCountdown } from "@/shared/lib/useNow";

export function MakerConnectionRetryView({
  description,
  detail,
  onRetry,
  retryDisabled = false,
  testId = "maker-redial-countdown",
}: {
  description: string;
  detail?: string;
  onRetry: () => void;
  retryDisabled?: boolean;
  testId?: string;
}) {
  return (
    <Box
      data-testid={testId}
      sx={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 1.5,
      }}
    >
      <CircularProgressWithSubtitle description={description} />
      {detail == null ? null : (
        <Typography variant="body2" color="text.secondary" textAlign="center">
          Last attempt: {detail}
        </Typography>
      )}
      <Button
        variant="outlined"
        size="small"
        disabled={retryDisabled}
        onClick={onRetry}
      >
        Retry now
      </Button>
    </Box>
  );
}

export function MakerRedialCountdownView({
  secondsLeft,
  onRetry,
}: {
  secondsLeft: number;
  onRetry: () => void;
}) {
  return (
    <MakerConnectionRetryView
      description={
        secondsLeft === 0
          ? "Maker offline — waiting for the next connection attempt"
          : `Maker offline — retrying connection in ${secondsLeft}s`
      }
      onRetry={onRetry}
    />
  );
}

export default function MakerRedialCountdown({
  deadlineMs,
  onRetry,
}: {
  deadlineMs: number | null;
  onRetry: () => void;
}) {
  if (deadlineMs == null) {
    return <MakerRedialCountdownView secondsLeft={0} onRetry={onRetry} />;
  }

  return <LiveMakerRedialCountdown deadlineMs={deadlineMs} onRetry={onRetry} />;
}

function LiveMakerRedialCountdown({
  deadlineMs,
  onRetry,
}: {
  deadlineMs: number;
  onRetry: () => void;
}) {
  const secondsLeft = useCountdown(deadlineMs);
  return <MakerRedialCountdownView secondsLeft={secondsLeft} onRetry={onRetry} />;
}
