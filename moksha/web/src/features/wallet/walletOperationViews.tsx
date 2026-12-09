import {
  WalletOperationKind,
  type WalletOperationOutcome,
} from "gui-shared/models";
import type { BrowserRootState } from "@/state/store";
import { selectWallet, selectWalletOperations } from "@/state/walletSlice";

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

export function selectWalletSyncErrors(state: BrowserRootState): string[] {
  return walletSyncFailures(
    selectWalletOperations(state),
    selectWallet(state) != null,
  ).map((failure) => failure.error);
}
