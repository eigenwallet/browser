import { useEffect, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
} from "@mui/material";
import { send, type Message } from "./api";
import { healthReport } from "./health";

export default function HealthReview({
  peerId,
  request,
  onSent,
  onClose,
}: {
  peerId: string;
  request?: Message;
  onSent: () => void;
  onClose: () => void;
}) {
  const [report, setReport] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let active = true;
    healthReport().then(
      (body) => {
        if (active) setReport(body);
      },
      () => {
        if (active) setError("Could not prepare the health report.");
      },
    );
    return () => {
      active = false;
    };
  }, []);

  async function approve() {
    if (!report || sending) return;
    setSending(true);
    setError(null);
    try {
      await send(peerId, "report", report, request?.id);
    } catch {
      setError("Could not confirm delivery. Check the chat before retrying.");
      setSending(false);
      return;
    }
    onSent();
  }

  return (
    <Dialog
      open
      fullWidth
      maxWidth="sm"
      onClose={sending ? undefined : onClose}
      aria-labelledby="health-review-title"
    >
      <DialogTitle id="health-review-title">Review health report</DialogTitle>
      <DialogContent dividers>
        <DialogContentText>
          Sending shares this snapshot with the developer in your support chat.
          Each new report needs your approval.
        </DialogContentText>
        {report !== null ? (
          <Box
            component="pre"
            sx={{
              fontSize: 13,
              whiteSpace: "pre-wrap",
              overflowWrap: "anywhere",
            }}
          >
            {report}
          </Box>
        ) : error === null ? (
          <p role="status">Preparing report…</p>
        ) : null}
        {error && <Alert severity="error">{error}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button autoFocus disabled={sending} onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="contained"
          disabled={!report || sending}
          onClick={approve}
        >
          {sending ? "Sending…" : "Send report"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
