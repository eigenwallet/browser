// @vitest-environment jsdom
import {
  BobStateName,
  StorageIssueReason,
  StorageKeyClass,
  SwapDriverKind,
  SwapDriverPhase,
  SwapTransactionKind,
  type PastSwap,
  type ResumableSwap,
  type WalletTransaction,
  type WalletTransactionSwap,
} from "gui-shared/models";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { untilDialogGone } from "@/shared/test/testSupport";
import { formatFinishedAt } from "@/shared/lib/formatTime";
import type { BrowserSwapDriver } from "@/state/swapsSlice";
import { PastSwapHistory, SwapRecordDetailsDialog } from "./pastSwapViews";

vi.mock("gui-shared/components", async (importOriginal) => ({
  GroupedAddress: (
    await importOriginal<typeof import("gui-shared/components")>()
  ).GroupedAddress,
  ...(await import("@/shared/test/testSupport")).displayComponents,
}));

const stored = vi.hoisted(() => ({
  state: {
    history: {
      resumableSwaps: [] as ResumableSwap[],
      walletTransactions: [] as WalletTransaction[],
    },
    swaps: { drivers: {} as Record<string, BrowserSwapDriver> },
  },
}));
vi.mock("@/state/store", () => ({
  useBrowserSelector: (selector: (state: unknown) => unknown) =>
    selector(stored.state),
}));

let root: Root;

beforeEach(() => {
  const element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  stored.state.history = { resumableSwaps: [], walletTransactions: [] };
  stored.state.swaps = { drivers: {} };
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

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

const refunded: PastSwap = {
  ...finished,
  swap_id: "refunded-swap",
  state_name: BobStateName.BtcRefunded,
};

const unreadable = {
  swap_id: "5236a72e-0000-4000-8000-000000000000",
  finished_at_micros: Date.parse("2026-08-11T12:00:00Z") * 1_000,
  error: "Completed swap has no state containing its agreed amounts",
};

type HistoryProps = Parameters<typeof PastSwapHistory>[0];

async function history(
  swaps: HistoryProps["swaps"],
  status: HistoryProps["status"] = { type: "ready" },
  hasMore = false,
) {
  await act(async () =>
    root.render(
      <PastSwapHistory
        swaps={swaps}
        status={status}
        hasMore={hasMore}
        onRetry={() => {}}
      />,
    ),
  );
}

async function click(selector: string) {
  await act(async () => document.querySelector<HTMLElement>(selector)!.click());
}

async function details(
  swap: Parameters<typeof SwapRecordDetailsDialog>[0]["swap"],
) {
  await act(async () =>
    root.render(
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
  it("shows every step of a running swap, marks the step it is in, and closes to the milestones", async () => {
    const { finished_at_micros: _, ...running } = finished;
    const dialog = await details(running);
    const toggle = () =>
      dialog.querySelector<HTMLElement>(
        '[data-testid="swap-progress-toggle"]',
      )!;

    expect(steps(dialog)).toEqual([
      "done Started",
      "done Setup completed",
      "done Bitcoin lock ready to publish",
      "done Bitcoin locked",
      "current Monero redeemed",
    ]);
    expect(toggle().textContent).toBe("Show fewer steps");

    await act(async () => toggle().click());
    expect(steps(dialog)).toEqual([
      "done Started",
      "done Setup completed",
      "done Bitcoin locked",
      "current Monero redeemed",
    ]);
  });

  it("shows the milestones of a swap that ended and opens every step", async () => {
    const dialog = await details(finished);
    const toggle = () =>
      dialog.querySelector<HTMLElement>(
        '[data-testid="swap-progress-toggle"]',
      )!;

    expect(steps(dialog)).toEqual([
      "done Started",
      "done Setup completed",
      "done Bitcoin locked",
      "done Monero redeemed",
    ]);
    expect(toggle().textContent).toBe("Show all 5 steps (1 more)");

    await act(async () => toggle().click());
    expect(steps(dialog)).toEqual([
      "done Started",
      "done Setup completed",
      "done Bitcoin lock ready to publish",
      "done Bitcoin locked",
      "done Monero redeemed",
    ]);
  });

  it("opens each transaction in a block explorer of its chain", async () => {
    const dialog = await details(finished);
    const links = [
      ...dialog.querySelectorAll<HTMLAnchorElement>(
        '[data-testid="swap-transaction-explorer"]',
      ),
    ];

    expect(
      links.map((link) => [link.getAttribute("aria-label"), link.href]),
    ).toEqual([
      [
        "Open in block explorer: Bitcoin lock",
        `https://mempool.space/testnet/tx/${"ab".repeat(32)}`,
      ],
      [
        "Open in block explorer: Monero redeem",
        `https://stagenet.xmrchain.net/tx/${"cd".repeat(32)}`,
      ],
    ]);
    expect(links.map((link) => link.target)).toEqual(["_blank", "_blank"]);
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
          { type: "Unreadable", content: unreadable },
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
    expect(markup).toContain("has no state containing its agreed amounts");
    expect(markup).not.toContain("Could not read past swaps");
  });

  it("shows skeleton rows while it loads, nothing before, and a line without swaps", () => {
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
    expect(pending).toContain('aria-label="Past swaps"');
    expect(pending).toContain('data-testid="past-swaps-loading"');
    expect(pending).toContain("Loading past swaps");
    expect(empty).toContain(
      "No swaps yet. A swap that you start on a swap site shows here.",
    );
    expect(empty).toContain('aria-label="Past swaps"');
    expect(empty.match(/data-blank/g)).toHaveLength(3);
  });

  it("shows the amounts as Bitcoin → Monero, and no Monero for a refund", async () => {
    await history([
      { type: "Readable", content: finished },
      { type: "Readable", content: refunded },
    ]);

    expect(
      [...document.querySelectorAll("th")].map((cell) => cell.textContent),
    ).toEqual(["Date", "Result", "Bitcoin", "", "Monero", "Details"]);
    const cells = (id: string) =>
      [...document.querySelectorAll(`[data-testid="past-swap-${id}"] td`)].map(
        (cell) => cell.textContent,
      );
    expect(cells("finished-swap").slice(1, 5)).toEqual([
      "Swap complete",
      "100000 sats",
      "→",
      "2000000000000 piconero",
    ]);
    expect(cells("refunded-swap").slice(1, 5)).toEqual([
      "Bitcoin refunded",
      "100000 sats",
      "",
      "",
    ]);
  });

  it("opens a swap's details from its button and from its row", async () => {
    await history([
      { type: "Readable", content: finished },
      { type: "Unreadable", content: unreadable },
    ]);
    const dialog = () =>
      document.querySelector(
        '[data-testid="past-swap-details-dialog-finished-swap"]',
      );

    expect(
      document
        .querySelector('[data-testid="past-swap-details-open-finished-swap"]')
        ?.getAttribute("aria-label"),
    ).toBe(
      `View details: Swap complete, ${formatFinishedAt(finished.finished_at_micros)}`,
    );
    await click('[data-testid="past-swap-details-open-finished-swap"]');
    expect(dialog()?.textContent).toContain("Swap complete");
    expect(document.activeElement?.textContent).toBe("Swap details");
    expect(dialog()?.contains(document.activeElement)).toBe(true);
    await act(async () =>
      [...document.querySelectorAll<HTMLElement>('[role="dialog"] button')]
        .find((button) => button.textContent === "Done")!
        .click(),
    );
    expect(dialog()).not.toBeNull();
    await untilDialogGone();

    await click('[data-testid="past-swap-finished-swap"] td');
    expect(dialog()).not.toBeNull();

    const row = document.querySelector(
      `[data-testid="past-swap-unreadable-${unreadable.swap_id}"]`,
    )!;
    expect(
      [...row.querySelectorAll("button")].map((button) =>
        button.getAttribute("aria-label"),
      ),
    ).toEqual(["Copy swap ID"]);
  });

  const pending = {
    type: "pending",
    request_id: "older",
    response_received: false,
  } as const;
  const other = { type: "Readable", content: refunded } as const;
  const selected = { type: "Readable", content: finished } as const;
  const dialog = () => document.querySelector('[role="dialog"]');

  async function openBeforeReload() {
    await history([other, selected]);
    await click('[data-testid="past-swap-details-open-finished-swap"]');
    expect(dialog()?.textContent).toContain("4receive-address");
  }

  it("keeps the dialog but no old fields while loading the selected swap", async () => {
    await openBeforeReload();
    const frame = dialog();
    await history([], pending);
    expect(dialog()).toBe(frame);
    expect(frame?.textContent).toContain("Loading swap details");
    expect(frame?.textContent).not.toContain("4receive-address");
    await history([other], { type: "ready" }, true);
    expect(dialog()).toBe(frame);
    expect(frame?.contains(document.activeElement)).toBe(true);
    await history([
      other,
      {
        type: "Readable",
        content: { ...finished, monero_receive_address: "4new-address" },
      },
    ]);
    expect(dialog()).toBe(frame);
    expect(frame?.textContent).toContain("4new-address");
    expect(frame?.textContent).not.toContain("4receive-address");

    await act(async () =>
      [...frame!.querySelectorAll("button")]
        .find((button) => button.textContent === "Done")!
        .click(),
    );
    await untilDialogGone();
    expect(document.activeElement).toBe(
      document.querySelector('[data-testid="past-swap-details-open-finished-swap"]'),
    );
  });

  it.each(["removed", "unreadable", "failed", "closed"])(
    "forgets the selection when the swap is %s during refresh",
    async (outcome) => {
      await openBeforeReload();
      await history([other], pending);
      expect(dialog()).not.toBeNull();
      if (outcome === "closed") {
        await act(async () =>
          [...dialog()!.querySelectorAll("button")]
            .find((button) => button.textContent === "Done")!
            .click(),
        );
      } else if (outcome === "unreadable") {
        await history(
          [
            other,
            {
              type: "Unreadable",
              content: { ...unreadable, swap_id: finished.swap_id },
            },
          ],
          pending,
        );
      } else if (outcome === "failed") {
        await history([other], { type: "failed", error: "read failed" }, true);
      } else {
        await history([other]);
      }
      await untilDialogGone();
      await history([other, selected]);
      expect(dialog()).toBeNull();
    },
  );

  it("shows the swap of the open details as the list has it now", async () => {
    const render = (swap: PastSwap) =>
      act(async () =>
        root.render(
          <PastSwapHistory
            swaps={[{ type: "Readable", content: swap }]}
            status={{ type: "ready" }}
            onRetry={() => {}}
          />,
        ),
      );
    await render(finished);
    await click('[data-testid="past-swap-details-open-finished-swap"]');

    await render({ ...finished, monero_receive_address: "4new-address" });
    const dialog = document.querySelector(
      '[data-testid="past-swap-details-dialog-finished-swap"]',
    );
    expect(dialog?.textContent).toContain("4new-address");
    expect(dialog?.textContent).not.toContain("4receive-address");
  });
});

const ready = (swap_id: string, updatedAt: string): ResumableSwap => ({
  type: "Ready",
  content: {
    swap_id,
    btc_amount: 50_000,
    xmr_amount: 1_000_000_000_000,
    maker_peer_id: "maker",
    btc_lock_fee: 1_000,
    cancel_timelock: 20,
    punish_timelock: 40,
    state_name: "btc is locked",
    updated_at: `${updatedAt} +00:00:00`,
    warnings: [],
  },
});

const lock = (
  swap_id: string,
  record: Partial<WalletTransactionSwap> = {},
): WalletTransaction => ({
  txid: `lock-${swap_id}`,
  received_sats: 0,
  sent_sats: 51_000,
  confirmation: { type: "Unconfirmed", content: {} },
  swap: {
    swap_id,
    maker_peer_id: "maker",
    kind: SwapTransactionKind.BitcoinLock,
    btc_amount: 50_000,
    xmr_amount: 1_000_000_000_000,
    state_name: BobStateName.BtcLocked,
    transactions: [
      { kind: SwapTransactionKind.BitcoinLock, txid: `lock-${swap_id}` },
    ],
    monero_receive_address: "4running-address",
    states: [BobStateName.Started, BobStateName.BtcLocked].map(
      (state_name, index) => ({
        state_name,
        entered_at_micros: Date.parse("2026-08-12T08:00:00Z") * 1_000 + index,
      }),
    ),
    ...record,
  },
});

const running = (): BrowserSwapDriver => ({
  kind: SwapDriverKind.Resume,
  phase: SwapDriverPhase.Running,
  terminal: null,
});

const rowIds = () =>
  [...document.querySelectorAll("tbody tr:not([data-blank])")].map((row) =>
    row.getAttribute("data-testid"),
  );
const cells = (testId: string) =>
  [...document.querySelectorAll(`[data-testid="${testId}"] td`)].map(
    (cell) => cell.textContent,
  );

describe("PastSwapHistory with unfinished swaps", () => {
  it("lists the unfinished swaps first, newest first, as In progress or Paused", async () => {
    stored.state.history.resumableSwaps = [
      ready("paused-swap", "2026-08-12 09:00:00.000"),
      ready("running-swap", "2026-08-12 10:00:00.000"),
    ];
    stored.state.swaps.drivers = { "running-swap": running() };
    await history([{ type: "Readable", content: finished }]);

    expect(rowIds()).toEqual([
      "past-swap-in-progress-running-swap",
      "past-swap-in-progress-paused-swap",
      "past-swap-finished-swap",
    ]);
    expect(cells("past-swap-in-progress-running-swap").slice(0, 5)).toEqual([
      `Updated ${formatFinishedAt(Date.parse("2026-08-12T10:00:00Z") * 1_000)}`,
      "In progress",
      "50000 sats",
      "→",
      "1000000000000 piconero",
    ]);
    expect(cells("past-swap-in-progress-paused-swap")[1]).toBe("Paused");
  });

  it("opens the details from the wallet record, and links to the Swap tab without one", async () => {
    stored.state.history.resumableSwaps = [
      ready("running-swap", "2026-08-12 10:00:00.000"),
      ready("paused-swap", "2026-08-12 09:00:00.000"),
    ];
    stored.state.history.walletTransactions = [lock("running-swap")];
    stored.state.swaps.drivers = { "running-swap": running() };
    await history([]);

    const link = document.querySelector<HTMLAnchorElement>(
      '[data-testid="past-swap-in-progress-open-paused-swap"]',
    )!;
    expect(link.textContent).toBe("Open on Swap tab");
    expect(link.getAttribute("aria-label")).toBe(
      `Open on Swap tab: Paused, Updated ${formatFinishedAt(Date.parse("2026-08-12T09:00:00Z") * 1_000)}`,
    );
    expect(
      document
        .querySelector(
          '[data-testid="past-swap-in-progress-details-open-running-swap"]',
        )
        ?.getAttribute("aria-label"),
    ).toBe(
      `View details: In progress, Updated ${formatFinishedAt(Date.parse("2026-08-12T10:00:00Z") * 1_000)}`,
    );
    expect(link.getAttribute("href")).toBe("#");
    await click('[data-testid="past-swap-in-progress-paused-swap"] td');
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    await click(
      '[data-testid="past-swap-in-progress-details-open-running-swap"]',
    );
    const dialog = document.querySelector(
      '[data-testid="past-swap-details-dialog-running-swap"]',
    );
    expect(dialog?.textContent).toContain("4running-address");
    expect(dialog?.textContent).toContain("0.00050000 BTC→ 1.000000000000 XMR");
  });

  it("shows no Monero for an unfinished swap that published its refund", async () => {
    const refunding = ready("refunding-swap", "2026-08-12 10:00:00.000");
    if (refunding.type !== "Ready") throw new Error("not a ready swap");
    refunding.content.state_name = BobStateName.BtcPartiallyRefunded;
    stored.state.history.resumableSwaps = [refunding];
    stored.state.history.walletTransactions = [
      lock("refunding-swap", {
        state_name: BobStateName.BtcPartiallyRefunded,
      }),
    ];
    stored.state.swaps.drivers = { "refunding-swap": running() };
    await history([]);

    expect(cells("past-swap-in-progress-refunding-swap").slice(1, 5)).toEqual([
      "In progress",
      "50000 sats",
      "",
      "",
    ]);
    await click(
      '[data-testid="past-swap-in-progress-details-open-refunding-swap"]',
    );
    const dialog = document.querySelector(
      '[data-testid="past-swap-details-dialog-refunding-swap"]',
    );
    expect(dialog?.textContent).toContain("0.00050000 BTClocked");
    expect(dialog?.textContent).not.toContain("→");
  });

  it("lists a swap that started after the list was read, from its wallet record", async () => {
    stored.state.history.walletTransactions = [lock("new-swap")];
    stored.state.swaps.drivers = { "new-swap": running() };
    await history([]);

    expect(rowIds()).toEqual(["past-swap-in-progress-new-swap"]);
    expect(cells("past-swap-in-progress-new-swap").slice(0, 2)).toEqual([
      `Updated ${formatFinishedAt(Date.parse("2026-08-12T08:00:00Z") * 1_000 + 1)}`,
      "In progress",
    ]);
  });

  it("lists a swap that finishes once, as finished", async () => {
    stored.state.history.resumableSwaps = [
      ready("finished-swap", "2026-08-10 12:00:00.000"),
      ready("ending-swap", "2026-08-12 10:00:00.000"),
    ];
    stored.state.history.walletTransactions = [
      lock("ending-swap", { finished_at_micros: 1 }),
    ];
    await history([{ type: "Readable", content: finished }]);

    expect(rowIds()).toEqual(["past-swap-finished-swap"]);
  });

  it("leaves out a blocked swap, which has no amounts", async () => {
    stored.state.history.resumableSwaps = [
      {
        type: "Blocked",
        content: {
          swap_id: "blocked-swap",
          key_class: StorageKeyClass.StateEntry,
          reason: StorageIssueReason.InvalidValue,
        },
      },
    ];
    stored.state.history.walletTransactions = [lock("blocked-swap")];
    await history([]);

    expect(rowIds()).toEqual([]);
    expect(document.body.textContent).toContain("No swaps yet.");
  });

  it("leaves out a wallet record without a state, which has no time", async () => {
    stored.state.history.walletTransactions = [
      lock("stateless-swap", { states: [] }),
      lock("new-swap"),
    ];
    await history([]);

    expect(rowIds()).toEqual(["past-swap-in-progress-new-swap"]);
  });

  it("lists a swap once, with its latest time, when the list names it twice", async () => {
    stored.state.history.resumableSwaps = [
      ready("twice-swap", "2026-08-12 09:00:00.000"),
      ready("twice-swap", "2026-08-12 10:00:00.000"),
    ];
    await history([]);

    expect(rowIds()).toEqual(["past-swap-in-progress-twice-swap"]);
    expect(cells("past-swap-in-progress-twice-swap")[0]).toBe(
      `Updated ${formatFinishedAt(Date.parse("2026-08-12T10:00:00Z") * 1_000)}`,
    );
  });
});
