import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  SvgIcon,
  Tooltip,
} from "@mui/material";
import {
  CircularProgressWithSubtitle,
  CliLogsBox,
} from "gui-shared/components";
import type { CliLog } from "gui-shared/models";
import { useLogScrollback, type HashedLog } from "gui-shared/store";
import { useMemo, useState } from "react";
import { openExtensionWallet, usesExtension } from "@/engine-client/extensionTransport";
import { PROMPT_WINDOW } from "@/extension/prompt/promptWindow";

export default function SwapLogsDialog({ swapId }: { swapId: string | null }) {
  const [open, setOpen] = useState(false);
  const testId = swapId === null ? "swap-logs" : `swap-logs-${swapId}`;

  if (usesExtension) {
    return (
      <Tooltip title="View logs in the extension">
        <IconButton
          size="small"
          aria-label="View logs in the extension"
          data-testid={testId}
          onClick={openExtensionWallet}
        >
          <LogsIcon />
        </IconButton>
      </Tooltip>
    );
  }

  return (
    <>
      <Tooltip title="View swap logs">
        <IconButton
          size="small"
          aria-label="View swap logs"
          data-testid={testId}
          onClick={() => setOpen(true)}
        >
          <LogsIcon />
        </IconButton>
      </Tooltip>
      {open && (
        <OpenSwapLogsDialog swapId={swapId} onClose={() => setOpen(false)} />
      )}
    </>
  );
}

function OpenSwapLogsDialog({
  swapId,
  onClose,
}: {
  swapId: string | null;
  onClose: () => void;
}) {
  const { logs, failure } = useLogScrollback();
  const swapLogs = useMemo(
    () =>
      swapId === null
        ? logs
        : (logs?.filter(({ log }) => isRelatedToSwap(log, swapId)) ?? null),
    [logs, swapId],
  );

  return (
    <Dialog
      open
      onClose={onClose}
      fullWidth
      maxWidth="lg"
      fullScreen={PROMPT_WINDOW}
    >
      <DialogTitle sx={{ overflowWrap: "anywhere" }}>
        {swapId === null ? "Logs" : `Logs of swap ${swapId}`}
      </DialogTitle>
      <DialogContent>
        {failure != null ? (
          <Alert severity="error">
            The persisted log could not be read: {failure.message}
          </Alert>
        ) : swapLogs == null ? (
          <Box
            sx={{
              minHeight: "12rem",
              display: "grid",
              placeItems: "center",
            }}
          >
            <CircularProgressWithSubtitle description="Loading swap logs" />
          </Box>
        ) : swapLogs.length === 0 ? (
          <Alert severity="info">
            {swapId === null
              ? "There are no retained engine logs."
              : "No retained engine logs mention this swap."}
          </Alert>
        ) : (
          <CliLogsBox
            minHeight="min(20rem, 70vh)"
            logs={swapLogs}
            label={swapId === null ? "Logs" : "Logs relevant to the swap"}
          />
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} variant="contained">
          Close
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export function isRelatedToSwap(log: CliLog | string, swapId: string): boolean {
  return (typeof log === "string" ? log : JSON.stringify(log)).includes(swapId);
}

function LogsIcon() {
  return (
    <SvgIcon fontSize="small">
      <path d="M4 5h16v2H4V5Zm0 4h16v2H4V9Zm0 4h10v2H4v-2Zm0 4h10v2H4v-2Zm12-4h4v6h-4v-6Z" />
    </SvgIcon>
  );
}
