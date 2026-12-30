import { Alert, Box, Button } from "@mui/material";
import EngineCrashesPanel from "@/features/diagnostics/EngineCrashesPanel";
import RefreshOutlined from "@mui/icons-material/RefreshOutlined";
import RecoveryCard from "@/shared/ui/RecoveryCard";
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
      <RecoveryCard
        kind={death.connectionLost ? "connection" : "engine"}
        details={death.connectionLost ? null : death.reason}
        title={death.connectionLost ? "Connection lost" : "The engine stopped"}
        testId="engine-died"
        action={
          <Button
            variant="contained"
            startIcon={<RefreshOutlined />}
            data-testid="engine-died-reload"
            onClick={onReload}
          >
            {death.connectionLost ? "Reload tab" : "Reload"}
          </Button>
        }
      >
        {death.connectionLost ? (
          <>
            {death.reason}
            <Box component="span" sx={{ display: "block" }}>
              Reload this tab to reconnect and check your swaps.
            </Box>
          </>
        ) : (
          "The wallet engine could not start. Reload to try again."
        )}
      </RecoveryCard>
      {reloadError != null && (
        <Alert
          severity="error"
          sx={{ mt: 2 }}
          data-testid="engine-reload-failed"
        >
          {reloadError}
        </Alert>
      )}
      {!death.connectionLost && (
        <Box sx={{ mt: 3 }}>
          <EngineCrashesPanel />
        </Box>
      )}
    </WindowPage>
  );
}
