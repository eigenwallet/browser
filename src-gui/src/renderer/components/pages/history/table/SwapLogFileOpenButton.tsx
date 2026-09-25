import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
} from "@mui/material";
import { ButtonProps } from "@mui/material/Button";
import { CliLogsBox, PromiseInvokeButton } from "gui-shared/components";
import { GetLogsResponse, parseCliLogString } from "gui-shared/models";
import { HashedLog, hashLogs } from "gui-shared/store";
import { useState } from "react";
import { getLogsOfSwap } from "renderer/rpc";

export default function SwapLogFileOpenButton({
  swapId,
  ...props
}: { swapId: string } & ButtonProps) {
  const [logs, setLogs] = useState<HashedLog[] | null>(null);

  function onLogsReceived(response: GetLogsResponse) {
    const parsedLogs = response.logs.map(parseCliLogString);
    setLogs(hashLogs(parsedLogs));
  }

  return (
    <>
      <PromiseInvokeButton
        onSuccess={onLogsReceived}
        onInvoke={() => getLogsOfSwap(swapId, false)}
        {...props}
      >
        View full logs
      </PromiseInvokeButton>
      <PromiseInvokeButton
        onSuccess={onLogsReceived}
        onInvoke={() => getLogsOfSwap(swapId, true)}
        {...props}
      >
        View redacted logs
      </PromiseInvokeButton>
      {logs && (
        <Dialog open onClose={() => setLogs(null)} fullWidth maxWidth="lg">
          <DialogTitle>Logs of swap {swapId}</DialogTitle>
          <DialogContent>
            <CliLogsBox
              minHeight="min(20rem, 70vh)"
              logs={logs}
              label="Logs relevant to the swap"
            />
          </DialogContent>
          <DialogActions>
            <Button
              onClick={() => setLogs(null)}
              variant="contained"
              color="primary"
            >
              Close
            </Button>
          </DialogActions>
        </Dialog>
      )}
    </>
  );
}
