// @vitest-environment jsdom
import {
  StorageIssueReason,
  StorageKeyClass,
  type ResumableSwap,
} from "gui-shared/models";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResumableSwapRows } from "./ResumableSwapRows";

vi.mock("gui-shared/components", async () => ({
  ...(await import("@/shared/test/testSupport")).displayComponents,
}));

const ready: ResumableSwap = {
  type: "Ready",
  content: {
    swap_id: "ready-swap",
    btc_amount: 100_000,
    xmr_amount: 2_000_000_000_000,
    maker_peer_id: "maker",
    btc_lock_fee: 1_000,
    cancel_timelock: 20,
    punish_timelock: 40,
    state_name: "btc is locked",
    updated_at: "2026-08-10 12:00:00 UTC",
    warnings: [],
  },
};

const readyRows = ["one", "two", "three"].map(
  (id): ResumableSwap => ({
    type: "Ready",
    content: { ...ready.content, swap_id: id },
  }),
);

const blocked: ResumableSwap = {
  type: "Blocked",
  content: {
    swap_id: "blocked-swap",
    key_class: StorageKeyClass.StateEntry,
    reason: StorageIssueReason.InvalidState,
  },
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("ResumableSwapRows", () => {
  it.each([
    ["no rows", [], 0],
    ["only a blocked row", [blocked], 0],
    ["a ready row", [ready], 1],
    ["three ready rows", readyRows, 1],
  ] as const)(
    "starts a clock only for a shown age (%s)",
    async (_, entries, timers) => {
      vi.useFakeTimers();
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
      const root = createRoot(document.createElement("div"));
      await act(async () =>
        root.render(
          <ResumableSwapRows
            entries={[...entries]}
            renderResume={() => null}
          />,
        ),
      );
      expect(vi.getTimerCount()).toBe(timers);
      await act(async () => root.unmount());
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("renders ready and blocked decisions but only gives ready swaps an action", () => {
    const entries: ResumableSwap[] = [
      {
        type: "Ready",
        content: {
          swap_id: "ready-swap",
          btc_amount: 100_000,
          xmr_amount: 2_000_000_000_000,
          maker_peer_id: "maker",
          btc_lock_fee: 1_000,
          cancel_timelock: 20,
          punish_timelock: 40,
          state_name: "btc is locked",
          updated_at: "2026-08-10 12:00:00 UTC",
          warnings: [
            {
              key_class: StorageKeyClass.MakerPeer,
              reason: StorageIssueReason.ConcurrentValues,
            },
          ],
        },
      },
      {
        type: "Blocked",
        content: {
          swap_id: "blocked-swap",
          key_class: StorageKeyClass.StateEntry,
          reason: StorageIssueReason.InvalidState,
        },
      },
    ];

    vi.useFakeTimers({ now: Date.parse("2026-08-10T13:00:00Z") });
    const markup = renderToStaticMarkup(
      <ResumableSwapRows
        entries={entries}
        renderResume={(swap) => <button>Resume {swap.swap_id}</button>}
      />,
    );

    expect(markup).toContain("ready-swap");
    expect(markup).toContain("blocked-swap");
    expect(markup).toContain("Resume ready-swap");
    expect(markup).not.toContain("Resume blocked-swap");
    expect(markup).toContain("Replicated storage warning");
    expect(markup).toContain("Swap cannot be resumed");
    expect(markup).toContain("state entry: invalid swap state");
  });
});
