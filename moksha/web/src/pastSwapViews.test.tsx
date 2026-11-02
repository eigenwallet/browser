// @vitest-environment jsdom
import { SwapTransactionKind, type PastSwap } from "gui-shared/models";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PastSwapHistory } from "./pastSwapViews";

vi.mock("gui-shared/components", () => ({
  ClickToCopy: ({ children }: { children: ReactNode }) => <>{children}</>,
  SatsAmount: ({ amount }: { amount: number }) => <span>{amount} sats</span>,
  PiconeroAmount: ({ amount }: { amount: number }) => (
    <span>{amount} piconero</span>
  ),
}));

const finished: PastSwap = {
  swap_id: "finished-swap",
  btc_amount: 100_000,
  xmr_amount: 2_000_000_000_000,
  state_name: "xmr is redeemed",
  finished_at_micros: Date.parse("2026-08-10T12:00:00Z") * 1_000,
  transactions: [
    { kind: SwapTransactionKind.BitcoinLock, txid: "ab".repeat(32) },
    { kind: SwapTransactionKind.MoneroRedeem, txid: "cd".repeat(32) },
  ],
};

describe("PastSwapHistory", () => {
  it("opens a dialog with the exact amounts and transaction ids", async () => {
    const element = document.createElement("div");
    document.body.append(element);
    const root = createRoot(element);
    await act(async () =>
      root.render(
        <PastSwapHistory
          swaps={[finished, { ...finished, swap_id: "bare", transactions: [] }]}
          status={{ type: "ready" }}
          onRetry={() => {}}
        />,
      ),
    );
    await act(async () =>
      document
        .querySelector<HTMLElement>(
          '[data-testid="past-swap-details-open-finished-swap"]',
        )!
        .click(),
    );
    const text = document.body.textContent;
    expect(text).toContain("0.00100000 BTC");
    expect(text).toContain("2.000000000000 XMR");
    expect(text).not.toContain("(100000 sats)");
    expect(text).not.toContain("(2000000000000 piconero)");
    expect(text).toContain("ab".repeat(32));
    expect(text).toContain("cd".repeat(32));
    expect(text).toContain("Monero redeem");
    await act(async () => root.unmount());
  });

  it("renders a completed swap as a compact amount and outcome row", () => {
    const markup = renderToStaticMarkup(
      <PastSwapHistory
        swaps={[finished]}
        status={{ type: "ready" }}
        onRetry={() => {}}
      />,
    );

    expect(markup).toContain("100000 sats");
    expect(markup).toContain("2000000000000 piconero");
    expect(markup).toContain("Swap complete");
  });

  it("shows skeleton rows while it loads, and nothing without history", () => {
    const unread = renderToStaticMarkup(
      <PastSwapHistory
        swaps={[]}
        status={{ type: "idle" }}
        onRetry={() => {}}
      />,
    );
    const pending = renderToStaticMarkup(
      <PastSwapHistory
        swaps={[]}
        status={{
          type: "pending",
          request_id: "past-swaps",
          response_received: false,
        }}
        onRetry={() => {}}
      />,
    );
    const empty = renderToStaticMarkup(
      <PastSwapHistory
        swaps={[]}
        status={{ type: "ready" }}
        onRetry={() => {}}
      />,
    );

    expect(unread).toBe("");
    expect(pending).toContain("Past swaps");
    expect(pending).toContain('data-testid="past-swaps-loading"');
    expect(pending).toContain("Loading past swaps");
    expect(empty).toBe("");
  });

  it("renders a failed query with an empty list and a retry action", () => {
    const markup = renderToStaticMarkup(
      <PastSwapHistory
        swaps={[]}
        status={{ type: "failed", error: "database unavailable" }}
        onRetry={() => {}}
      />,
    );

    expect(markup).toContain("Could not read past swaps");
    expect(markup).toContain("database unavailable");
    expect(markup).toContain("Retry");
    expect(markup).toContain('data-testid="past-swaps"');
  });
});
