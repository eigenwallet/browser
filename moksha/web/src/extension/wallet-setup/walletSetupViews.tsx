import { Alert, AlertTitle, Box, Typography } from "@mui/material";
import {
  selectEndpoints,
  selectSyncServers,
  selectMoneroLockConfirmations,
  selectOnChainBackup,
} from "@/state/browserSettingsSlice";
import { useBrowserSelector } from "@/state/store";
import { EngineState } from "@/engine-client/useEngine";
import ExpandableErrorDetails from "@/shared/ui/ExpandableErrorDetails";
import { EngineButton } from "@/shared/ui/takerCommonViews";
import { selectWalletSetupError, setupWalletCommand } from "@/state/walletSlice";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";

export function WalletSetupRetry({ engine }: { engine: EngineState }) {
  const { esploraUrl } = useBrowserSelector(selectEndpoints);
  const syncServers = useBrowserSelector(selectSyncServers);
  const confirmations = useBrowserSelector(selectMoneroLockConfirmations);
  const onChainBackup = useBrowserSelector(selectOnChainBackup);
  return (
    <Box
      sx={{
        p: { xs: 2.5, sm: 3.5 },
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        flexWrap: "wrap",
        gap: 2,
      }}
    >
      <Typography color="text.secondary">
        Wallet setup did not finish.
      </Typography>
      <EngineButton
        engine={engine}
        testId="wallet-setup-retry"
        command={() =>
          setupWalletCommand(
            esploraUrl,
            syncServers,
            BUILD_NETWORK,
            confirmations,
            onChainBackup,
            null,
          )
        }
      >
        Try again
      </EngineButton>
    </Box>
  );
}

export function WalletSetupFailurePane() {
  const error = useBrowserSelector(selectWalletSetupError);

  if (error == null) {
    return null;
  }

  return (
    <Alert severity="error" data-testid="wallet-setup-error">
      <AlertTitle>Wallet setup failed</AlertTitle>
      <ExpandableErrorDetails error={error} />
    </Alert>
  );
}
