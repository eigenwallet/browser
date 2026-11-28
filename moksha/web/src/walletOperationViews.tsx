import {
  WalletOperationKind,
  type WalletOperationOutcome,
} from "gui-shared/models";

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

type WalletOperationOutcomes = Partial<
  Record<WalletOperationKind, WalletOperationOutcome>
>;

export function walletSyncFailures(
  outcomes: WalletOperationOutcomes,
  includeSetupFailure: boolean,
): { kind: string; error: string }[] {
  return Object.entries(outcomes).flatMap(([kind, outcome]) =>
    (kind === WalletOperationKind.Sync ||
      (includeSetupFailure && kind === WalletOperationKind.Setup)) &&
    outcome?.type === "Failed"
      ? [{ kind, error: outcome.content.error }]
      : [],
  );
}
