import SwapStepFrame from "@/features/swap/SwapStepFrame";
import { openMoksha } from "@/extension/platform/walletTab";
import { CrashStorageWarning } from "@/features/diagnostics/EngineCrashesPanel";
import { ENGINE_STOPPED_TITLE } from "./engineStopped";
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Typography,
} from "@mui/material";
import type { EngineDeath } from "@/protocol/engineLifecycle";
import { useState } from "react";
import { restartInRecovery } from "@/engine-client/engine";
import { EngineState, useReloadEngine } from "@/engine-client/useEngine";

export function PromptEngineStopped({
  death,
  step,
}: {
  death: EngineDeath;
  step: 1 | 2 | 3;
}) {
  const [openError, setOpenError] = useState<string | null>(null);
  const open = () => {
    setOpenError(null);
    openMoksha().catch((failure: unknown) =>
      setOpenError(
        failure instanceof Error ? failure.message : String(failure),
      ),
    );
  };
  return (
    <SwapStepFrame
      testId="prompt-engine-stopped"
      step={step}
      title={death.connectionLost ? "Connection lost" : ENGINE_STOPPED_TITLE}
      footer={
        <>
          <Button
            variant={death.connectionLost ? "outlined" : "contained"}
            data-testid="prompt-open-wallet"
            onClick={open}
          >
            Open wallet
          </Button>
          {death.connectionLost && (
            <Button
              variant="contained"
              data-testid="prompt-reconnect"
              onClick={() => location.reload()}
            >
              Reconnect
            </Button>
          )}
        </>
      }
    >
      {!death.connectionLost && <CrashStorageWarning />}
      <Alert severity="error">
        <EngineDeathReason reason={death.reason} />
      </Alert>
      <Typography color="text.secondary">
        {death.connectionLost
          ? "Reconnect to see if the wallet still needs an answer. This won’t resend your last action."
          : ENGINE_STOPPED_SWAPS}
      </Typography>
      {openError !== null && <Alert severity="error">{openError}</Alert>}
    </SwapStepFrame>
  );
}

const ENGINE_STOPPED_SWAPS =
  "Swaps are not being executed and will not complete until the wallet engine runs again.";

function EngineDeathReason({ reason }: { reason: string }) {
  return (
    <Box
      component="pre"
      sx={{
        margin: 0,
        whiteSpace: "pre-wrap",
        overflowWrap: "anywhere",
        fontFamily: "monospace",
        fontSize: "0.8rem",
      }}
    >
      {reason}
    </Box>
  );
}

export function EngineDeathPane({ engine }: { engine: EngineState }) {
  const [ignored, setIgnored] = useState(false);
  const restart = useReloadEngine();
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const recover = () => {
    setRecoveryError(null);
    restartInRecovery().catch((failure: unknown) =>
      setRecoveryError(
        failure instanceof Error ? failure.message : String(failure),
      ),
    );
  };

  if (engine.lifecycle.phase !== "dead") {
    return null;
  }
  const { death } = engine.lifecycle;

  return (
    <>
      <Dialog
        open={!ignored}
        onClose={(_event, reason) => {
          if (reason === "backdropClick") return;
          setIgnored(true);
        }}
        aria-labelledby="engine-died-title"
        data-testid="engine-died-dialog"
      >
        <DialogTitle id="engine-died-title">{ENGINE_STOPPED_TITLE}</DialogTitle>
        <DialogContent>
          <CrashStorageWarning />
          <DialogContentText
            component="pre"
            sx={{
              whiteSpace: "pre-wrap",
              overflowWrap: "anywhere",
              fontFamily: "monospace",
              fontSize: "0.8rem",
            }}
          >
            {death.reason}
          </DialogContentText>
          {restart.error !== null && (
            <Alert severity="error" sx={{ mt: 2 }}>
              {restart.error}
            </Alert>
          )}
          {recoveryError !== null && (
            <Alert severity="error" sx={{ mt: 2 }}>
              {recoveryError}
            </Alert>
          )}
          <DialogContentText sx={{ mt: 2 }}>
            {ENGINE_STOPPED_SWAPS} Reload restarts the extension&apos;s wallet
            engine, which reopens this wallet and resumes its swaps. If it stops
            again while opening the wallet, start without opening it to read the
            diagnostics first.
          </DialogContentText>
        </DialogContent>
        <DialogActions
          disableSpacing
          sx={{
            flexDirection: { xs: "column", sm: "row" },
            alignItems: { xs: "stretch", sm: "center" },
            gap: 1,
          }}
        >
          <Button
            variant="outlined"
            onClick={() => setIgnored(true)}
            data-testid="engine-died-ignore"
          >
            Ignore
          </Button>
          <Button
            variant="outlined"
            onClick={recover}
            data-testid="engine-died-recovery"
          >
            Start without opening the wallet
          </Button>
          <Button
            variant="contained"
            autoFocus
            onClick={restart.reload}
            data-testid="engine-died-reload"
          >
            Reload
          </Button>
        </DialogActions>
      </Dialog>
      <Alert
        severity="error"
        data-testid="engine-died"
        sx={{ "& .MuiAlert-message": { maxHeight: "30vh", overflowY: "auto" } }}
        action={
          <Button color="inherit" size="small" onClick={restart.reload}>
            Reload
          </Button>
        }
      >
        <AlertTitle>{ENGINE_STOPPED_TITLE}</AlertTitle>
        <EngineDeathReason reason={death.reason} />
      </Alert>
    </>
  );
}
