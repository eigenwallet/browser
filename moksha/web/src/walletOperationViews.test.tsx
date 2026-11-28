import { WalletOperationKind } from "gui-shared/models";
import { describe, expect, it } from "vitest";
import { walletIsSyncing, walletSyncFailures } from "./walletOperationViews";

describe("wallet operation views", () => {
  it("keeps the Sync action active for initial and requested scans", () => {
    expect(walletIsSyncing(false, WalletOperationKind.Setup)).toBe(false);
    expect(walletIsSyncing(true, WalletOperationKind.Setup)).toBe(true);
    expect(walletIsSyncing(true, WalletOperationKind.Sync)).toBe(true);
    expect(walletIsSyncing(true, null)).toBe(false);
  });

  it("counts an initial scan failure after the local wallet has opened", () => {
    const outcomes = {
      [WalletOperationKind.Setup]: {
        type: "Failed" as const,
        content: { error: "Initial scan failed" },
      },
    };

    expect(walletSyncFailures(outcomes, false)).toEqual([]);
    expect(walletSyncFailures(outcomes, true)).toEqual([
      { kind: WalletOperationKind.Setup, error: "Initial scan failed" },
    ]);
  });
});
