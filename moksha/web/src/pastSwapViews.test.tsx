import type { PastSwap } from "gui-shared/models";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PastSwapHistory } from "./pastSwapViews";

vi.mock("gui-shared/components", () => ({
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
};

describe("PastSwapHistory", () => {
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
