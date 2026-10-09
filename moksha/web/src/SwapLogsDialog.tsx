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

export default function SwapLogsDialog({ swapId }: { swapId: string }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Tooltip title="View swap logs">
        <IconButton
          size="small"
          aria-label="View swap logs"
          data-testid={`swap-logs-${swapId}`}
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
  swapId: string;
  onClose: () => void;
}) {
  const { logs, failure } = useLogScrollback();
  const swapLogs = useMemo(
    () => logs?.filter(({ log }) => isRelatedToSwap(log, swapId)) ?? null,
    [logs, swapId],
  );

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="lg">
      <DialogTitle>Logs of swap {swapId}</DialogTitle>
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
            No retained engine logs mention this swap.
          </Alert>
        ) : (
          <CliLogsBox
            minHeight="min(20rem, 70vh)"
            logs={swapLogs}
            label="Logs relevant to the swap"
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

export function isRelatedToSwap(
  log: CliLog | string,
  swapId: string,
): boolean {
  return (typeof log === "string" ? log : JSON.stringify(log)).includes(swapId);
}

function LogsIcon() {
  return (
    <SvgIcon fontSize="small">
      <path d="M4 5h16v2H4V5Zm0 4h16v2H4V9Zm0 4h10v2H4v-2Zm0 4h10v2H4v-2Zm12-4h4v6h-4v-6Z" />
    </SvgIcon>
  );
}
