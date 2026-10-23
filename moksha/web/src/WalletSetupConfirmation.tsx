import { CheckCircleOutline } from "@mui/icons-material";
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
} from "@mui/material";
import { useAppDispatch } from "gui-shared/store";
import { useBrowserSelector } from "./store";
import { walletSetupConfirmationDismissed } from "./browserTakerSlice";

export default function WalletSetupConfirmation() {
  const open = useBrowserSelector(
    (state) => state.browserTaker.walletSetupComplete,
  );
  const dispatch = useAppDispatch();
  const close = () => dispatch(walletSetupConfirmationDismissed());
  return (
    <Dialog
      open={open}
      onClose={close}
      maxWidth="xs"
      fullWidth
      aria-labelledby="wallet-ready-title"
      data-testid="wallet-setup-confirmation"
    >
      <DialogTitle id="wallet-ready-title">
        <Box sx={{ display: "flex", gap: 1.5, alignItems: "center" }}>
          <CheckCircleOutline color="success" />
          Your wallet is ready
        </Box>
      </DialogTitle>
      <DialogContent>
        <Typography color="text.secondary" sx={{ mt: 1 }}>
          You can now open a swap site and choose an offer. You’ll review and
          confirm each swap here in the extension.
        </Typography>
      </DialogContent>
      <DialogActions>
        <Button
          variant="contained"
          onClick={() => {
            close();
            location.hash = "";
          }}
        >
          Explore swap sites
        </Button>
      </DialogActions>
    </Dialog>
  );
}
