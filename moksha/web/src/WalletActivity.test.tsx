// @vitest-environment jsdom
import { SwapTransactionKind, type WalletTransaction } from "gui-shared/models";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WalletActivity } from "./WalletActivity";

vi.mock("gui-shared/components", () => ({
  ClickToCopy: ({ children }: { children: ReactNode }) => <>{children}</>,
  PiconeroAmount: ({ amount }: { amount: number }) => (
    <span>{amount} piconero</span>
  ),
}));

const now = new Date(2026, 9, 30, 15, 0);
const seconds = (date: Date) => Math.floor(date.getTime() / 1_000);

const swap = {
  swap_id: "swap-1",
  btc_amount: 109_000,
  xmr_amount: 141_671_940_000,
  state_name: "btc is locked",
  transactions: [
    { kind: SwapTransactionKind.BitcoinLock, txid: "aa".repeat(32) },
  ],
};

const transactions: WalletTransaction[] = [
  {
    txid: "pending",
    received_sats: 250_000,
    sent_sats: 0,
    confirmation: {
      type: "Unconfirmed",
      content: { last_seen: seconds(new Date(2026, 9, 30, 14, 2)) },
    },
    address: "bc1q0g9lxxxxxxxxxxxxxxxxxxxxxxx4rrqa",
  },
  {
    txid: "aa".repeat(32),
    received_sats: 39_000,
    sent_sats: 150_000,
    fee_sats: 2_000,
    confirmation: {
      type: "Confirmed",
      content: { height: 12, time: seconds(new Date(2026, 9, 30, 11, 40)) },
    },
    address: "bc1qlockxxxxxxxxxxxxxxxxxxxxxxxxxxx",
    swap: { ...swap, kind: SwapTransactionKind.BitcoinLock },
  },
  {
    txid: "refund",
    received_sats: 98_420,
    sent_sats: 0,
    confirmation: {
      type: "Confirmed",
      content: { height: 11, time: seconds(new Date(2026, 9, 29, 22, 16)) },
    },
    swap: {
      ...swap,
      swap_id: "swap-2",
      kind: SwapTransactionKind.BitcoinRefund,
      state_name: "btc is refunded",
      finished_at_micros: Date.parse("2026-10-29T22:20:00Z") * 1_000,
    },
  },
  {
    txid: "sent",
    received_sats: 0,
    sent_sats: 50_200,
    fee_sats: 200,
    confirmation: {
      type: "Confirmed",
      content: { height: 10, time: seconds(new Date(2026, 9, 26, 18, 5)) },
    },
    address: "bc1qxg37xxxxxxxxxxxxxxxxxxxxxxjqzsa",
  },
];

let root: Root | null = null;

async function render() {
  const element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  await act(async () =>
    root!.render(
      <WalletActivity
        transactions={transactions}
        status={{ type: "ready" }}
        onRetry={() => {}}
        now={now}
      />,
    ),
  );
}

function row(txid: string): HTMLElement {
  return document.querySelector<HTMLElement>(
    `[data-testid="wallet-activity-${txid}"]`,
  )!;
}

async function click(testId: string) {
  await act(async () =>
    document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!.click(),
  );
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

describe("WalletActivity", () => {
  it("groups the transactions by day, newest first", async () => {
    await render();
    const days = [...document.querySelectorAll("h3")].map(
      (heading) => heading.textContent,
    );
    expect(days).toEqual([
      "Today",
      "Yesterday",
      new Intl.DateTimeFormat(undefined, {
        day: "numeric",
        month: "long",
      }).format(new Date(2026, 9, 26)),
    ]);
  });

  it("signs the exact amounts and tags pending and swap rows", async () => {
    await render();
    expect(row("pending").textContent).toContain("Received");
    expect(row("pending").textContent).toContain("+0.00250000 BTC");
    expect(row("pending").textContent).toContain("bc1q0g9l…4rrqa");
    expect(row("pending").textContent).toContain("Pending");

    const lock = row("aa".repeat(32)).textContent;
    expect(lock).toContain("Bitcoin locked for a swap");
    expect(lock).toContain("Swap");
    expect(lock).toContain("→ 141671940000 piconero");
    expect(lock).toContain("−0.00111000 BTC");
    expect(lock).not.toContain("Pending");

    expect(row("refund").textContent).toContain("Swap refunded");
    expect(row("refund").textContent).toContain("+0.00098420 BTC");
    expect(row("sent").textContent).toContain("Sent");
    expect(row("sent").textContent).toContain("to bc1qxg37…jqzsa");
    expect(row("sent").textContent).toContain("−0.00050200 BTC");
  });

  it("filters deposits and swaps", async () => {
    await render();
    await click("wallet-activity-filter-deposits");
    expect(row("pending")).not.toBeNull();
    expect(row("aa".repeat(32))).toBeNull();
    expect(row("refund")).toBeNull();
    expect(row("sent")).toBeNull();

    await click("wallet-activity-filter-swaps");
    expect(row("pending")).toBeNull();
    expect(row("aa".repeat(32))).not.toBeNull();
    expect(row("refund")).not.toBeNull();
    expect(row("sent")).toBeNull();
  });

  it("opens the details of the swap of a swap row", async () => {
    await render();
    await click(`wallet-activity-${"aa".repeat(32)}`);
    const dialog = document.querySelector(
      '[data-testid="past-swap-details-dialog-swap-1"]',
    );
    expect(dialog?.textContent).toContain("0.00109000 BTC (109000 sats)");
    expect(dialog?.textContent).toContain("Bitcoin lock");
    expect(dialog?.textContent).toContain("aa".repeat(32));
    expect(dialog?.textContent).not.toContain("Finished");
  });

  it("links every transaction to the block explorer, beside its row", async () => {
    await render();
    const links = [
      ...document.querySelectorAll<HTMLAnchorElement>(
        '[data-testid="wallet-activity-explorer"]',
      ),
    ];

    expect(links).toHaveLength(transactions.length);
    expect(links[0].href).toMatch(
      /^https:\/\/mempool\.space(\/testnet)?\/tx\/pending$/,
    );
    expect(
      links[1].closest(`[data-testid="wallet-activity-${"aa".repeat(32)}"]`),
    ).toBeNull();
  });
});
