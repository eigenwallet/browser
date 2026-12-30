import { Alert, AlertTitle } from "@mui/material";
import { retryWalletSetup, startAfterStoreLoss } from "@/engine-client/engine";
import { useBrowserSelector } from "@/state/store";
import { EngineState } from "@/engine-client/useEngine";
import ExpandableErrorDetails from "@/shared/ui/ExpandableErrorDetails";
import RecoveryCard from "@/shared/ui/RecoveryCard";
import ActionButton from "@/shared/ui/ActionButton";
import {
  selectWalletSetupError,
  selectWalletStoreLost,
} from "@/state/walletSlice";

export function WalletSetupRetry({ engine }: { engine: EngineState }) {
  const lost = useBrowserSelector(selectWalletStoreLost);
  const error = useBrowserSelector(selectWalletSetupError);
  return (
    <RecoveryCard
      kind="wallet"
      testId="wallet-setup-error"
      title={lost ? "Wallet data lost" : "Wallet setup failed"}
      details={error}
      action={
        <ActionButton
          variant="contained"
          data-testid={lost ? "wallet-store-reset" : "wallet-setup-retry"}
          disabled={!lost && engine.lifecycle.phase === "dead"}
          onInvoke={lost ? startAfterStoreLoss : retryWalletSetup}
        >
          {lost ? "Set up again" : "Try again"}
        </ActionButton>
      }
    >
      {lost
        ? "Chrome lost the wallet data for this profile. Restore your wallet with your seed phrase or a backup file."
        : "Wallet setup did not finish."}
    </RecoveryCard>
  );
}

export function WalletSetupFailurePane() {
  const error = useBrowserSelector(selectWalletSetupError);
  const lost = useBrowserSelector(selectWalletStoreLost);

  if (error == null) {
    return null;
  }

  return (
    <Alert severity="error" data-testid="wallet-setup-error">
      <AlertTitle>{lost ? "Wallet data lost" : "Wallet setup failed"}</AlertTitle>
      <ExpandableErrorDetails error={error} />
    </Alert>
  );
}
