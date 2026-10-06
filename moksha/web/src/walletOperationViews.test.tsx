import { WalletOperationKind } from "gui-shared/models";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  walletIsSyncing,
  WalletOperationFailures,
} from "./walletOperationViews";

describe("WalletOperationFailures", () => {
  it("keeps the Sync action active for initial and requested scans", () => {
    expect(walletIsSyncing(false, WalletOperationKind.Setup)).toBe(false);
    expect(walletIsSyncing(true, WalletOperationKind.Setup)).toBe(true);
    expect(walletIsSyncing(true, WalletOperationKind.Sync)).toBe(true);
    expect(walletIsSyncing(true, null)).toBe(false);
  });

  it("renders a terminal operation failure instead of leaving it in the store", () => {
    const markup = renderToStaticMarkup(
      <WalletOperationFailures
        outcomes={{
          [WalletOperationKind.Sync]: {
            type: "Failed",
            content: { error: "Esplora unavailable" },
          },
        }}
      />,
    );

    expect(markup).toContain("Wallet synchronization failed");
    expect(markup).toContain("<details");
    expect(markup).toContain("Technical details");
    expect(markup).toContain("Esplora unavailable");
  });

  it("shows an initial scan failure after the local wallet has opened", () => {
    const hidden = renderToStaticMarkup(
      <WalletOperationFailures
        outcomes={{
          [WalletOperationKind.Setup]: {
            type: "Failed",
            content: { error: "Initial scan failed" },
          },
        }}
      />,
    );
    const visible = renderToStaticMarkup(
      <WalletOperationFailures
        includeSetupFailure
        outcomes={{
          [WalletOperationKind.Setup]: {
            type: "Failed",
            content: { error: "Initial scan failed" },
          },
        }}
      />,
    );

    expect(hidden).toBe("");
    expect(visible).toContain("Wallet synchronization failed");
    expect(visible).toContain("Initial scan failed");
  });
});
