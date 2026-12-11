import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
} from "@mui/material";
import {
  SWAP_SETUP_ERROR_ACTION_LABEL,
  SWAP_SETUP_ERROR_COPY,
  type SwapSetupErrorAction,
  type SwapSetupErrorView,
} from "@/protocol/swapSetupErrors";

export default function SwapSetupFailureDialog({
  error,
  onDone,
  onAction,
}: {
  error: SwapSetupErrorView;
  onDone: () => void;
  onAction?: (action: SwapSetupErrorAction) => void;
}) {
  const copy = SWAP_SETUP_ERROR_COPY[error.kind];
  const action = onAction === undefined ? null : copy.action;

  return (
    <Dialog
      open
      onClose={onDone}
      aria-labelledby="swap-setup-failure-title"
      data-testid="swap-setup-failure-dialog"
    >
      <DialogTitle id="swap-setup-failure-title">{copy.title}</DialogTitle>
      <DialogContent>
        <DialogContentText>{copy.body}</DialogContentText>
        {error.details === null ? null : (
          <Box
            component="details"
            data-testid="swap-setup-failure-details"
            sx={{
              mt: 2,
              typography: "body2",
              color: "text.secondary",
              "& > summary": { cursor: "pointer" },
            }}
          >
            <summary>Details</summary>
            <DialogContentText
              variant="body2"
              sx={{ mt: 0.5, overflowWrap: "anywhere" }}
            >
              {error.details}
            </DialogContentText>
          </Box>
        )}
      </DialogContent>
      <DialogActions>
        {action === null ? null : (
          <Button onClick={onDone} data-testid="swap-setup-failure-close">
            Close
          </Button>
        )}
        <Button
          variant="contained"
          onClick={() => {
            onDone();
            if (action !== null) onAction?.(action);
          }}
          autoFocus
          data-testid="swap-setup-failure-action"
        >
          {action === null ? "Done" : SWAP_SETUP_ERROR_ACTION_LABEL[action]}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
