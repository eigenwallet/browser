import {
  StorageIssueReason,
  StorageKeyClass,
  type ReadyResumableSwap,
  type ResumableSwap,
} from "gui-shared/models";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SwapAmounts } from "@/state/swapsSlice";
import SwapAmountsToolbar, { selectSwapAmounts } from "./SwapAmountsToolbar";

vi.mock(
  "gui-shared/components",
  async () => (await import("@/shared/test/testSupport")).displayComponents,
);

const ready: ReadyResumableSwap = {
  swap_id: "running-swap",
  btc_amount: 100_000,
  xmr_amount: 2_000_000_000_000,
  maker_peer_id: "maker",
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
  it("renders nothing while the amounts are unknown", () => {
    expect(
      renderToStaticMarkup(
        <SwapAmountsToolbar swapId="running-swap" amounts={null} />,
      ),
    ).toBe("");
  });
});

describe("selectSwapAmounts", () => {
  it.each<[string, ResumableSwap[], Record<string, SwapAmounts>, SwapAmounts | null]>([
    [
      "finds the record among other entries",
      [
        blocked,
        { type: "Ready", content: { ...ready, swap_id: "other-swap" } },
        { type: "Ready", content: ready },
      ],
      {},
      ready,
    ],
    [
      "uses the approved amounts before the durable record exists",
      [blocked],
      { "running-swap": approved },
      approved,
    ],
    [
      "prefers the durable record once the engine reports it",
      [{ type: "Ready", content: ready }],
      { "running-swap": approved },
      ready,
    ],
    ["returns null with only a blocked entry", [blocked], {}, null],
    ["returns null with no entries", [], {}, null],
  ])("%s", (_, resumable, approvedAmounts, expected) => {
    expect(selectSwapAmounts(resumable, approvedAmounts, "running-swap")).toBe(
      expected,
    );
  });
});
