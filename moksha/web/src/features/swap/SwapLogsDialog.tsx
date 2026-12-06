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
import { CircularProgressWithSubtitle } from "gui-shared/components";
import { useLogScrollback } from "gui-shared/store";
import { useMemo, useState, type ReactNode } from "react";
import LogViewer from "@/shared/ui/logViewer/LogViewer";
import { toLogLine, type LogLine } from "@/shared/ui/logViewer/logLines";
import { PROMPT_WINDOW } from "@/extension/prompt/promptWindow";
import { SwapIdentity } from "./SwapCardFrame";

export default function SwapLogsDialog({
  swapId,
  details,
}: {
  swapId: string | null;
  details?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const testId = swapId === null ? "swap-logs" : `swap-logs-${swapId}`;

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
        <OpenSwapLogsDialog
          swapId={swapId}
          details={details}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function OpenSwapLogsDialog({
  swapId,
  details,
  onClose,
}: {
  swapId: string | null;
  details: ReactNode;
  onClose: () => void;
}) {
  const { logs, failure } = useLogScrollback();
  const swapLogs = useMemo(
    () =>
      swapId === null
        ? logs
        : (logs?.filter((entry) => isRelatedToSwap(toLogLine(entry), swapId)) ??
          null),
    [logs, swapId],
  );

  const close = (
    <Button onClick={onClose} variant="contained">
      Close
    </Button>
  );
  const loaded = failure == null && swapLogs != null && swapLogs.length > 0;

  return (
    <Dialog
      open
      onClose={onClose}
      fullWidth
      maxWidth="lg"
      fullScreen={PROMPT_WINDOW}
      slotProps={{
        paper: {
          sx: loaded && !PROMPT_WINDOW ? { height: "min(760px, 90vh)" } : {},
        },
      }}
    >
      <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1 }}>
        Logs
        {swapId !== null && (
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.25 }}>
            <SwapIdentity swapId={swapId} />
            {details}
          </Box>
        )}
      </DialogTitle>
      <DialogContent sx={{ display: "flex", flexDirection: "column" }}>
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
          <LogViewer
            logs={swapLogs}
            label={swapId === null ? "Logs" : "Logs relevant to the swap"}
            fileName={swapId === null ? "moksha-log" : `moksha-swap-${swapId}`}
            height="100%"
            actions={close}
          />
        )}
      </DialogContent>
      {!loaded && <DialogActions>{close}</DialogActions>}
    </Dialog>
  );
}

export function isRelatedToSwap(line: LogLine, swapId: string): boolean {
  return line.haystack.includes(swapId.toLowerCase());
}

function LogsIcon() {
  return (
    <SvgIcon fontSize="small">
      <path d="M4 5h16v2H4V5Zm0 4h16v2H4V9Zm0 4h10v2H4v-2Zm0 4h10v2H4v-2Zm12-4h4v6h-4v-6Z" />
    </SvgIcon>
  );
}
