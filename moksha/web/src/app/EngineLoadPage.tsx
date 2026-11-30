import { Alert, Box, Button, LinearProgress, Typography } from "@mui/material";
import EngineCrashesPanel from "@/features/diagnostics/EngineCrashesPanel";
import EigenwalletLogo from "@/shared/ui/EigenwalletLogo";
import {
  engineDeath,
  type EngineLifecycle,
  type EngineLoad,
} from "@/protocol/engineLifecycle";

type PendingEngineLifecycle = Exclude<EngineLifecycle, { phase: "ready" }>;

export default function EngineLoadPage({
  lifecycle,
  onReload,
  reloadError,
}: {
  lifecycle: PendingEngineLifecycle;
  onReload: () => void;
  reloadError: string | null;
}) {
  const died = engineDeath(lifecycle);
  const progress =
    lifecycle.phase === "dead" ? null : engineLoadProgress(lifecycle);

  return (
    <Box
      component="main"
      data-testid="engine-load"
      sx={{
        width: "100%",
        minHeight: "100dvh",
        display: "grid",
        placeItems: "center",
        px: 2,
        py: 5,
        bgcolor: "background.default",
      }}
    >
      <Box
        sx={{
          width: "100%",
          maxWidth: died == null ? 480 : 680,
          textAlign: died == null ? "center" : "left",
        }}
      >
        <Box
          aria-hidden
          sx={{
            width: 112,
            height: 112,
            mb: 3,
            mx: died == null ? "auto" : 0,
            display: "grid",
            placeItems: "center",
            borderRadius: "50%",
            bgcolor: "action.hover",
            "& img": { transform: "scale(1.6)" },
          }}
        >
          <EigenwalletLogo />
        </Box>
        <Typography
          component="h1"
          variant="h4"
          sx={{ fontSize: { xs: "2rem", sm: "2.5rem" } }}
        >
          {died == null ? "Loading the wallet engine" : "The engine stopped"}
        </Typography>
        {progress !== null && (
          <>
            <Typography color="text.secondary" sx={{ mt: 1, mb: 4 }}>
              The engine runs self-custodial swaps directly in this browser.
            </Typography>
            <Box role="status" aria-live="polite">
              <Typography
                variant="body1"
                fontWeight={700}
                data-testid="engine-load-label"
              >
                {progress.label}
              </Typography>
              <LinearProgress
                sx={{ mt: 1.5, height: 6, borderRadius: 999 }}
                data-testid="engine-load-bar"
                variant={
                  progress.value === null ? "indeterminate" : "determinate"
                }
                value={progress.value ?? undefined}
              />
            </Box>
          </>
        )}
        {died != null && (
          <Alert
            severity="error"
            data-testid="engine-died"
            sx={{ mt: 3 }}
            action={
              <Button color="inherit" size="small" onClick={onReload}>
                Reload
              </Button>
            }
          >
            {died.reason}
          </Alert>
        )}
        {died != null && reloadError != null && (
          <Alert
            severity="error"
            sx={{ mt: 2 }}
            data-testid="engine-reload-failed"
          >
            {reloadError}
          </Alert>
        )}
        {died != null && (
          <Box sx={{ mt: 3 }}>
            <EngineCrashesPanel />
          </Box>
        )}
      </Box>
    </Box>
  );
}

export function engineLoadProgress(
  load: Exclude<EngineLoad, { phase: "ready" }>,
): {
  label: string;
  value: number | null;
} {
  if (load.phase === "starting") {
    return { label: "Starting the engine", value: null };
  }

  const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

  if (load.total === null) {
    return {
      label: `Downloading the engine — ${megabytes(load.loaded)}`,
      value: null,
    };
  }

  const percent = (load.loaded / load.total) * 100;

  return {
    label: `Downloading the engine — ${megabytes(load.loaded)} / ${megabytes(
      load.total,
    )} (${Math.floor(percent)}%)`,
    value: percent,
  };
}
