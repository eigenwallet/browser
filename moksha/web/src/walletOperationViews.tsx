import { Alert, AlertTitle, Box } from "@mui/material";
import {
  WalletOperationKind,
  type WalletOperationOutcome,
} from "gui-shared/models";
import ExpandableErrorDetails from "./ExpandableErrorDetails";

export function walletIsSyncing(
  walletReady: boolean,
  active: WalletOperationKind | null,
): boolean {
  return (
    walletReady &&
    (active === WalletOperationKind.Setup ||
      active === WalletOperationKind.Sync)
  );
}

export function WalletOperationFailures({
  outcomes,
  includeSetupFailure = false,
}: {
  outcomes: Partial<Record<WalletOperationKind, WalletOperationOutcome>>;
  includeSetupFailure?: boolean;
}) {
  const failures = Object.entries(outcomes).flatMap(([kind, outcome]) =>
    (kind === WalletOperationKind.Sync ||
      (includeSetupFailure && kind === WalletOperationKind.Setup)) &&
    outcome?.type === "Failed"
      ? [
          {
            kind,
            error: outcome.content.error,
          },
        ]
      : [],
  );

  if (failures.length === 0) {
    return null;
  }

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
      {failures.map(({ kind, error }) => (
        <Alert
          severity="error"
          data-testid={`wallet-operation-${kind}`}
          key={kind}
        >
          <AlertTitle>Wallet synchronization failed</AlertTitle>
          <ExpandableErrorDetails error={error} />
        </Alert>
      ))}
    </Box>
  );
}
