import { Alert, Button, type ButtonProps } from "@mui/material";
import { Logout, RestartAlt } from "@mui/icons-material";
import { useState, type ReactNode } from "react";
import { closeWallet, reloadEngine } from "@/engine-client/engine";

export const RESTART_ENGINE_HELP =
  "Applies changed Bitcoin nodes, sync servers, lock confirmations and the on-chain backup, and reopens the selected wallet. Running swaps continue when the wallet is open again.";

export const CLOSE_WALLET_HELP =
  "Restarts the engine without opening a wallet, so you can restore a backup or choose another wallet. Unfinished swaps pause until you open this wallet again, and their refund deadlines keep running.";

export function RestartEngineButton({
  variant = "outlined",
}: {
  variant?: ButtonProps["variant"];
}) {
  return (
    <EngineControl
      testId="extension-engine-restart"
      variant={variant}
      icon={<RestartAlt />}
      action={reloadEngine}
    >
      Restart wallet engine
    </EngineControl>
  );
}

export function CloseWalletButton() {
  return (
    <EngineControl
      testId="extension-engine-close"
      variant="outlined"
      icon={<Logout />}
      action={closeWallet}
    >
      Close wallet
    </EngineControl>
  );
}

function EngineControl({
  testId,
  variant,
  icon,
  action,
  children,
}: {
  testId: string;
  variant: ButtonProps["variant"];
  icon: ReactNode;
  action: () => Promise<void>;
  children: ReactNode;
}) {
  const [error, setError] = useState<string | null>(null);
  const run = () => {
    setError(null);
    action().catch((failure: unknown) =>
      setError(failure instanceof Error ? failure.message : String(failure)),
    );
  };
  return (
    <>
      <Button
        variant={variant}
        startIcon={icon}
        data-testid={testId}
        onClick={run}
        sx={{ whiteSpace: "nowrap" }}
      >
        {children}
      </Button>
      {error !== null && (
        <Alert severity="error" sx={{ width: "100%" }}>
          {error}
        </Alert>
      )}
    </>
  );
}
