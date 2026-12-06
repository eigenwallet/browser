import { Alert, Box, Button, Typography } from "@mui/material";
import EngineCrashesPanel from "@/features/diagnostics/EngineCrashesPanel";
import EigenwalletLogo from "@/shared/ui/EigenwalletLogo";
import type { EngineDeath } from "@/protocol/engineLifecycle";
import { WindowPage } from "./AppWindow";

export default function EngineLoadPage({
  death,
  onReload,
  reloadError,
}: {
  death: EngineDeath;
  onReload: () => void;
  reloadError: string | null;
}) {
  return (
    <WindowPage testId="engine-load" maxWidth={680}>
      <Box
        aria-hidden
        sx={{
          width: 112,
          height: 112,
          mb: 3,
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
        The engine stopped
      </Typography>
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
        {death.reason}
      </Alert>
      {reloadError != null && (
        <Alert
          severity="error"
          sx={{ mt: 2 }}
          data-testid="engine-reload-failed"
        >
          {reloadError}
        </Alert>
      )}
      <Box sx={{ mt: 3 }}>
        <EngineCrashesPanel />
      </Box>
    </WindowPage>
  );
}
