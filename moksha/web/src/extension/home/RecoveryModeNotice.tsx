import { Alert, AlertTitle, Box, Button } from "@mui/material";
import { useBrowserSelector } from "@/state/store";
import { useReloadEngine } from "@/engine-client/useEngine";
import { selectActiveWallet } from "@/state/browserSettingsSlice";

export default function RecoveryModeNotice() {
  const activeWallet = useBrowserSelector(selectActiveWallet);
  const restart = useReloadEngine();
  return (
    <Box sx={{ display: "grid", gap: 2 }} data-testid="recovery-mode">
      <Alert severity="warning">
        <AlertTitle>Recovery mode</AlertTitle>
        The wallet engine started without opening{" "}
        {activeWallet === null
          ? "a wallet"
          : `the selected wallet ${activeWallet}`}
        . No swaps are running. Check the diagnostics and settings, then reopen
        the wallet to resume its swaps.
      </Alert>
      {restart.error !== null && (
        <Alert severity="error">{restart.error}</Alert>
      )}
      <Box>
        <Button
          variant="contained"
          onClick={restart.reload}
          data-testid="recovery-reopen"
        >
          Reopen selected wallet
        </Button>
      </Box>
    </Box>
  );
}
