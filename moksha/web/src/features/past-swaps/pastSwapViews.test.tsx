// @vitest-environment jsdom
import {
  BobStateName,
  SwapTransactionKind,
  type PastSwap,
} from "gui-shared/models";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PastSwapHistory, SwapRecordDetailsDialog } from "./pastSwapViews";

vi.mock(
  "gui-shared/components",
  async () => (await import("@/shared/test/testSupport")).displayComponents,
);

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
  monero_receive_address: "4receive-address",
  states: [
    BobStateName.Started,
    BobStateName.SwapSetupCompleted,
    BobStateName.BtcLockReadyToPublish,
    BobStateName.BtcLocked,
    BobStateName.XmrRedeemed,
  ].map((state_name, index) => ({
    state_name,
    entered_at_micros: Date.parse("2026-08-10T11:00:00Z") * 1_000 + index,
  })),
};

async function details(
  swap: Parameters<typeof SwapRecordDetailsDialog>[0]["swap"],
) {
  document.body.innerHTML = "";
  const element = document.createElement("div");
  document.body.append(element);
  await act(async () =>
    createRoot(element).render(
      <SwapRecordDetailsDialog swap={swap} open onClose={() => {}} />,
    ),
  );
  return document.querySelector<HTMLElement>('[role="dialog"]')!;
}

const steps = (dialog: HTMLElement) =>
  [...dialog.querySelectorAll('[data-testid="swap-progress-step"]')].map(
    (step) =>
      `${step.getAttribute("data-step")} ${step.querySelector('[data-testid="swap-progress-step-name"]')?.textContent}`,
  );

describe("SwapRecordDetailsDialog", () => {
  it("shows the milestones, opens every step, and marks the step a running swap is in", async () => {
    const { finished_at_micros: _, ...running } = finished;
    const dialog = await details(running);
    const toggle = () =>
      dialog.querySelector<HTMLElement>(
        '[data-testid="swap-progress-toggle"]',
      )!;

    expect(steps(dialog)).toEqual([
      "done Started",
      "done Setup completed",
      "done Bitcoin locked",
      "current Monero redeemed",
    ]);
    expect(toggle().textContent).toBe("Show all 5 steps (1 more)");

    await act(async () => toggle().click());
    expect(steps(dialog)[2]).toBe("done Bitcoin lock ready to publish");
    expect(
      (await details(finished)).querySelector('[data-step="current"]'),
    ).toBeNull();
  });

  it("calls a refund's Bitcoin locked and shows a website no address or progress", async () => {
    const {
      monero_receive_address: _address,
      states: _states,
      ...websiteCopy
    } = finished;
    const dialog = await details({
      ...websiteCopy,
      state_name: BobStateName.BtcRefunded,
      transactions: [],
    });

    expect(dialog.textContent).toContain("Bitcoin refunded");
    expect(dialog.textContent).toContain("0.00100000 BTClocked");
    expect(dialog.textContent).not.toContain("Monero receive address");
    expect(dialog.textContent).not.toContain("Progress");
    expect(dialog.textContent).not.toContain("Transactions");
  });
});

describe("PastSwapHistory", () => {
  it("keeps the readable swaps when one swap cannot be read", () => {
    const markup = renderToStaticMarkup(
      <PastSwapHistory
        swaps={[
          { type: "Readable", content: finished },
          {
            type: "Unreadable",
            content: {
              swap_id: "5236a72e-0000-4000-8000-000000000000",
              finished_at_micros: Date.parse("2026-08-11T12:00:00Z") * 1_000,
              error: "Completed swap has no state containing its agreed amounts",
            },
          },
        ]}
        status={{ type: "ready" }}
        onRetry={() => {}}
      />,
    );

    expect(markup).toContain('data-testid="past-swap-finished-swap"');
    expect(markup).toContain("2000000000000 piconero");
    expect(markup).toContain("100000 sats");
    expect(markup).toContain(
      'data-testid="past-swap-unreadable-5236a72e-0000-4000-8000-000000000000"',
    );
    expect(markup).toContain("Could not read this swap");
    expect(markup).toContain(
      "has no state containing its agreed amounts",
    );
    expect(markup).not.toContain("Could not read past swaps");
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
});
