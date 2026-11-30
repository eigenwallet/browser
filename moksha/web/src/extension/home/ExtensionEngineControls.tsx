import { Alert, Button, Tooltip } from "@mui/material";
import { useState } from "react";
import { closeWallet, reloadEngine } from "@/engine-client/engine";

export default function ExtensionEngineControls() {
  const [error, setError] = useState<string | null>(null);
  const run = (action: () => Promise<void>) => {
    setError(null);
    action().catch((failure: unknown) =>
      setError(failure instanceof Error ? failure.message : String(failure)),
    );
  };
  return (
    <>
      <Tooltip title="Applies changed sync servers and lock confirmations and reopens the selected wallet. Running swaps continue when the wallet is open again.">
        <Button
          variant="outlined"
          size="small"
          data-testid="extension-engine-restart"
          onClick={() => run(reloadEngine)}
        >
          Restart wallet engine
        </Button>
      </Tooltip>
      <Tooltip title="Restarts the engine without opening a wallet, so you can restore a backup or choose another wallet. Unfinished swaps pause until you open this wallet again, and their refund deadlines keep running.">
        <Button
          variant="outlined"
          size="small"
          data-testid="extension-engine-close"
          onClick={() => run(closeWallet)}
        >
          Close wallet
        </Button>
      </Tooltip>
      {error !== null && (
        <Alert severity="error" sx={{ width: "100%" }}>
          {error}
        </Alert>
      )}
    </>
  );
}
