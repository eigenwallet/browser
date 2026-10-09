import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
} from "@mui/material";
import { useState } from "react";

export default function SwapSetupFailureDialog({
  error,
  onDone,
}: {
  error: string;
  onDone?: () => void;
}) {
  const [open, setOpen] = useState(true);

  return (
    <Dialog
      open={open}
      disableEscapeKeyDown
      aria-labelledby="swap-setup-failure-title"
      data-testid="swap-setup-failure-dialog"
    >
      <DialogTitle id="swap-setup-failure-title">
        Swap setup failed
      </DialogTitle>
      <DialogContent>
        <SwapSetupFailureMessage error={error} />
      </DialogContent>
      <DialogActions>
        <Button
          variant="contained"
          onClick={() => {
            setOpen(false);
            onDone?.();
          }}
          autoFocus
        >
          Done
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export function SwapSetupFailureMessage({ error }: { error: string }) {
  return (
    <>
      <DialogContentText sx={{ overflowWrap: "anywhere" }}>
        {error}
      </DialogContentText>
      <DialogContentText sx={{ mt: 2 }}>Please try again.</DialogContentText>
    </>
  );
}
