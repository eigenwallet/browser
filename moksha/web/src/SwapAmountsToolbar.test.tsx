import {
  StorageIssueReason,
  StorageKeyClass,
  type ReadyResumableSwap,
  type ResumableSwap,
} from "gui-shared/models";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SwapAmounts } from "./browserSwapsSlice";
import SwapAmountsToolbar, { selectSwapAmounts } from "./SwapAmountsToolbar";

vi.mock("gui-shared/components", () => ({
  SatsAmount: ({ amount }: { amount: number }) => <span>{amount} sats</span>,
  PiconeroAmount: ({ amount }: { amount: number }) => (
    <span>{amount} piconero</span>
  ),
  BitcoinIcon: () => <span>bitcoin</span>,
  MoneroIcon: () => <span>monero</span>,
}));

const ready: ReadyResumableSwap = {
  swap_id: "running-swap",
  btc_amount: 100_000,
  xmr_amount: 2_000_000_000_000,
  btc_lock_fee: 1_000,
  cancel_timelock: 20,
  punish_timelock: 40,
  state_name: "btc is locked",
  updated_at: "2026-08-10T12:00:00Z",
  warnings: [],
};

const blocked: ResumableSwap = {
  type: "Blocked",
  content: {
    swap_id: "blocked-swap",
    key_class: StorageKeyClass.StateEntry,
    reason: StorageIssueReason.InvalidValue,
  },
};

const approved: SwapAmounts = {
  btc_amount: 250_000,
  xmr_amount: 5_000_000_000_000,
};

describe("SwapAmountsToolbar", () => {
  it("renders both amounts once they are known", () => {
    const markup = renderToStaticMarkup(
      <SwapAmountsToolbar swapId="running-swap" amounts={ready} />,
    );

    expect(markup).toContain("100000 sats");
    expect(markup).toContain("2000000000000 piconero");
    expect(markup).toContain('data-testid="swap-amounts-running-swap"');
  });

  it("renders nothing while the amounts are unknown", () => {
    expect(
      renderToStaticMarkup(
        <SwapAmountsToolbar swapId="running-swap" amounts={null} />,
      ),
    ).toBe("");
  });
});

describe("selectSwapAmounts", () => {
  it("finds a swap's record among the other resumable entries", () => {
    const resumable: ResumableSwap[] = [
      blocked,
      { type: "Ready", content: { ...ready, swap_id: "other-swap" } },
      { type: "Ready", content: ready },
    ];

    expect(selectSwapAmounts(resumable, {}, "running-swap")).toBe(ready);
  });

  it("falls back to the approved amounts before the durable record exists", () => {
    expect(
      selectSwapAmounts(
        [blocked],
        { "running-swap": approved },
        "running-swap",
      ),
    ).toBe(approved);
  });

  it("prefers the durable record once the engine reports it", () => {
    const resumable: ResumableSwap[] = [{ type: "Ready", content: ready }];

    expect(
      selectSwapAmounts(
        resumable,
        { "running-swap": approved },
        "running-swap",
      ),
    ).toBe(ready);
  });

  it("returns null for a swap with neither source yet", () => {
    expect(selectSwapAmounts([blocked], {}, "running-swap")).toBeNull();
    expect(selectSwapAmounts([], {}, "running-swap")).toBeNull();
  });
});

describe("SwapAmountsToolbar ETA", () => {
  it("shows the estimate on the right only when one exists", () => {
    const amounts: SwapAmounts = { btc_amount: 1, xmr_amount: 2 };
    expect(
      renderToStaticMarkup(
        <SwapAmountsToolbar swapId="s" amounts={amounts} etaMinutes={25} />,
      ),
    ).toContain("≈ 25 min left");
    expect(
      renderToStaticMarkup(
        <SwapAmountsToolbar swapId="s" amounts={amounts} etaMinutes={null} />,
      ),
    ).not.toContain("min left");
  });
});
