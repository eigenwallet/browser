import { Alert, Box, Button, Typography } from "@mui/material";
import { useState } from "react";
import { closeWallet, reloadEngine } from "./engine";

export default function ExtensionEngineControls() {
  const [error, setError] = useState<string | null>(null);
  const run = (action: () => Promise<void>) => {
    setError(null);
    action().catch((failure: unknown) =>
      setError(failure instanceof Error ? failure.message : String(failure)),
    );
  };
  return (
    <Box
      sx={{ display: "grid", gap: 1.5 }}
      data-testid="extension-engine-controls"
    >
      {error !== null && <Alert severity="error">{error}</Alert>}
      <Box>
        <Button variant="outlined" onClick={() => run(reloadEngine)}>
          Restart wallet engine
        </Button>
        <Typography
          variant="caption"
          color="text.secondary"
          display="block"
          sx={{ mt: 1 }}
        >
          Applies changed sync servers and lock confirmations and reopens the
          selected wallet. Not available while a swap is running.
        </Typography>
      </Box>
      <Box>
        <Button variant="outlined" onClick={() => run(closeWallet)}>
          Close wallet
        </Button>
        <Typography
          variant="caption"
          color="text.secondary"
          display="block"
          sx={{ mt: 1 }}
        >
          Restarts the engine without opening a wallet, so you can restore a
          backup or choose another wallet. Not available while this wallet has
          unfinished swaps.
        </Typography>
      </Box>
    </Box>
  );
}
