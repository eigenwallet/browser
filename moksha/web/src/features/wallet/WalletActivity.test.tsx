// @vitest-environment jsdom
import { SwapTransactionKind, type WalletTransaction } from "gui-shared/models";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { untilDialogGone } from "@/shared/test/testSupport";
import { ThemeProvider } from "@mui/material/styles";
import { Theme } from "gui-shared/components";
import { browserThemes } from "@/app/theme";
import { WalletActivity } from "./WalletActivity";

vi.mock("gui-shared/components", async (importOriginal) => ({
  ...(await importOriginal<typeof import("gui-shared/components")>()),
  ...(await import("@/shared/test/testSupport")).displayComponents,
}));

const now = new Date(2026, 9, 30, 15, 0);
const seconds = (date: Date) => Math.floor(date.getTime() / 1_000);

const swap = {
  swap_id: "swap-1",
  maker_peer_id: "maker",
  btc_amount: 109_000,
  xmr_amount: 141_671_940_000,
  state_name: "btc is locked",
  transactions: [
    { kind: SwapTransactionKind.BitcoinLock, txid: "aa".repeat(32) },
  ],
  monero_receive_address: "4receive-address",
  states: [],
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

const redeemTxid = "cc".repeat(32);
const redeemTransactions = [
  { kind: SwapTransactionKind.BitcoinLock, txid: "aa".repeat(32) },
  { kind: SwapTransactionKind.MoneroRedeem, txid: redeemTxid },
];

function withRedeem(finished_at_micros?: number): WalletTransaction[] {
  const redeemed = (transaction: WalletTransaction) => ({
    ...transaction,
    swap: {
      ...transaction.swap!,
      swap_id: "swap-1",
      finished_at_micros,
      transactions: redeemTransactions,
    },
  });
  return [
    transactions[0],
    redeemed(transactions[1]),
    redeemed(transactions[2]),
    transactions[3],
  ];
}

let root: Root | null = null;

async function render(shown = transactions) {
  const element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  await act(async () =>
    root!.render(
      <ThemeProvider theme={browserThemes[Theme.Dark]}>
        <WalletActivity
          transactions={shown}
          status={{ type: "ready" }}
          onRetry={() => {}}
          now={now}
        />
      </ThemeProvider>,
    ),
  );
}

function row(txid: string): HTMLElement {
  return document.querySelector<HTMLElement>(
    `[data-testid="wallet-activity-${txid}"]`,
  )!;
}

function date(txid: string): string | null | undefined {
  return row(txid).querySelector("td")?.textContent;
}

async function close() {
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="dialog"] button')]
      .find((button) => button.textContent === "Done")!
      .click(),
  );
  await untilDialogGone();
}

async function click(testId: string) {
  await act(async () =>
    document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!.click(),
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const time = (hours: number, minutes: number) =>
  new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(
    new Date(2026, 9, 30, hours, minutes),
  );

describe("WalletActivity", () => {
  it("dates each transaction with its day and time, newest first", async () => {
    await render();
    const day = new Intl.DateTimeFormat(undefined, {
      day: "numeric",
      month: "long",
    }).format(new Date(2026, 9, 26));

    expect(date("pending")).toBe(`Today, ${time(14, 2)}`);
    expect(date("aa".repeat(32))).toBe(`Today, ${time(11, 40)}`);
    expect(date("refund")).toBe(`Yesterday, ${time(22, 16)}`);
    expect(date("sent")).toBe(`${day}, ${time(18, 5)}`);
    expect(
      [...document.querySelectorAll("th")].map((cell) => cell.textContent),
    ).toEqual(["Date", "Transaction", "Amount", "Actions"]);
  });

  it("signs the exact amounts and tags pending and swap rows", async () => {
    await render();
    expect(row("pending").textContent).toContain("Received");
    expect(row("pending").textContent).toContain("+0.00250000 BTC");
    expect(row("pending").textContent).toContain("bc1q0g9l…4rrqa");
    expect(row("pending").textContent).toContain("Pending");

    const lock = row("aa".repeat(32)).textContent;
    expect(lock).toContain("Bitcoin locked for a swap");
    expect(lock).toContain("Swap swap-");
    expect(lock).toContain("→ 141671940000 piconero");
    expect(lock).toContain("−0.00111000 BTC");
    expect(lock).not.toContain("Pending");

    expect(row("refund").textContent).toContain("Swap refunded");
    expect(row("refund").textContent).toContain("+0.00098420 BTC");
    expect(row("sent").textContent).toContain("Sent");
    expect(row("sent").textContent).toContain("to bc1qxg37…jqzsa");
    expect(row("sent").textContent).toContain("−0.00050200 BTC");
  });

  it("shows a zero net spend without a credit sign", async () => {
    await render([
      { ...transactions[0], sent_sats: transactions[0].received_sats },
    ]);
    expect(row("pending").textContent).toContain("Sent");
    expect(
      row("pending").querySelector('[data-testid="wallet-activity-amount"]')
        ?.textContent,
    ).toBe("0.00000000 BTC");
  });

  it("titles a transaction by its net amount when it also spends", async () => {
    await render([
      {
        ...transactions[0],
        txid: "joint",
        received_sats: 90_000,
        sent_sats: 40_000,
        fee_sats: 1_000,
      },
    ]);
    expect(row("joint").textContent).toContain("Received");
    expect(row("joint").textContent).not.toContain("Sent");
    expect(row("joint").textContent).toContain("+0.00050000 BTC");
    expect(row("joint").textContent).toContain("bc1q0g9l…4rrqa");
    expect(row("joint").textContent).not.toContain("to bc1q");

    await click("wallet-activity-details-joint");
    const text = document.querySelector<HTMLElement>(
      '[data-testid="wallet-transaction-details-dialog-joint"]',
    )!.textContent;
    expect(text).toContain("TypeReceived");
    expect(text).toContain("Amount+0.00050000 BTC");
    expect(text).not.toContain("network fee");
    expect(text).toContain("Received atbc1q0g9l");
  });

  it("keeps a confirmed transaction with an unusable time", async () => {
    const [, confirmed] = transactions;
    await render([
      {
        ...confirmed,
        confirmation: {
          type: "Confirmed",
          content: { height: 12, time: 1_000_000_000_000_000 },
        },
      },
    ]);
    expect(date("aa".repeat(32))).toBe("Date unknown");
    expect(row("aa".repeat(32)).textContent).toContain("−0.00111000 BTC");
  });

  it("gives every row, a Monero redeem too, a details button beside its link", async () => {
    await render(withRedeem(now.getTime() * 1_000));
    const rowNames = new Set<string>();
    for (const txid of [
      "pending",
      "aa".repeat(32),
      "refund",
      "sent",
      redeemTxid,
    ]) {
      const actions = [
        ...row(txid).querySelectorAll("td:last-child > div > *"),
      ];
      const [details, explorer] = actions.map(
        (action) => action.getAttribute("aria-label") ?? "",
      );
      const rowName = details.replace(/^View details: /, "");
      expect(explorer).toBe(`Open in block explorer: ${rowName}`);
      const shownDate = date(txid);
      if (shownDate) expect(rowName.endsWith(`, ${shownDate}`)).toBe(true);
      rowNames.add(rowName);
      expect(actions[0].getAttribute("data-testid")).toBe(
        `wallet-activity-details-${txid}`,
      );
    }
    expect(rowNames.size).toBe(5);
  });

  it("opens the details of a transaction of no swap", async () => {
    await render();
    await click("wallet-activity-details-sent");

    const dialog = document.querySelector<HTMLElement>(
      '[data-testid="wallet-transaction-details-dialog-sent"]',
    )!;
    const text = dialog.textContent;
    expect(text).toContain("Transaction details");
    expect(text).toContain("TypeSent");
    expect(text).toContain("Amount, fee included−0.00050200 BTC");
    expect(text).toContain("Of which network fee0.00000200 BTC");
    expect(text).toContain("StatusConfirmed");
    expect(text).toContain(
      "First address paidbc1qxg37xxxxxxxxxxxxxxxxxxxxxxjqzsa",
    );
    expect(text).toContain("Transaction IDsent");
    expect(dialog.querySelector<HTMLAnchorElement>("a")?.href).toMatch(
      /^https:\/\/mempool\.space(\/testnet)?\/tx\/sent$/,
    );
    expect(
      document.querySelector('[data-testid^="past-swap-details-dialog-"]'),
    ).toBeNull();

    await close();
    await click("wallet-activity-pending");
    const pending = document.querySelector(
      '[data-testid="wallet-transaction-details-dialog-pending"]',
    )!.textContent;
    expect(pending).toContain("TypeReceived");
    expect(pending).toContain("StatusPending");
    expect(pending).toContain(
      "Received atbc1q0g9lxxxxxxxxxxxxxxxxxxxxxxx4rrqa",
    );
    expect(pending).toContain("Amount+0.00250000 BTC");
    expect(pending).not.toContain("Network fee");
  });

  it("says where Bitcoin arrives while there are no transactions", async () => {
    await render([]);
    expect(document.body.textContent).toContain(
      "No transactions yet. Bitcoin sent to your wallet address shows here.",
    );
    expect(document.querySelectorAll("tbody tr[data-blank]")).toHaveLength(3);
  });

  it("shows no fee on a deposit, as the sender paid it", async () => {
    await render([{ ...transactions[0], fee_sats: 300 }]);
    await click("wallet-activity-details-pending");
    const text = document.querySelector(
      '[data-testid="wallet-transaction-details-dialog-pending"]',
    )!.textContent;
    expect(text).not.toContain("fee");
    expect(text).not.toContain("0.00000300");
  });

  it("shows the confirmation of a transaction whose details are open", async () => {
    await render();
    await click("wallet-activity-details-pending");
    const dialog = () =>
      document.querySelector(
        '[data-testid="wallet-transaction-details-dialog-pending"]',
      )!.textContent;
    expect(dialog()).toContain("StatusPending");

    const confirmed: WalletTransaction = {
      ...transactions[0],
      confirmation: {
        type: "Confirmed",
        content: { height: 13, time: seconds(new Date(2026, 9, 30, 14, 30)) },
      },
    };
    await act(async () =>
      root!.render(
        <ThemeProvider theme={browserThemes[Theme.Dark]}>
          <WalletActivity
            transactions={[confirmed, ...transactions.slice(1)]}
            status={{ type: "ready" }}
            onRetry={() => {}}
            now={now}
          />
        </ThemeProvider>,
      ),
    );
    expect(dialog()).toContain("StatusConfirmed");
    expect(dialog()).toContain(`DateToday, ${time(14, 30)}`);
  });

  it("opens the details of a swap from its button, and from its row", async () => {
    await render();
    await click(`wallet-activity-details-${"aa".repeat(32)}`);
    expect(
      document.querySelector('[data-testid="past-swap-details-dialog-swap-1"]'),
    ).not.toBeNull();
    await close();

    await click(`wallet-activity-${"aa".repeat(32)}`);
    const dialog = document.querySelector(
      '[data-testid="past-swap-details-dialog-swap-1"]',
    );
    expect(dialog?.textContent).toContain("0.00109000 BTC");
    expect(dialog?.textContent).toContain("Bitcoin lock");
    expect(
      dialog?.querySelector(`[title="${"aa".repeat(32)}"]`),
    ).not.toBeNull();
    expect(dialog?.textContent).toContain("4receive-address");
    expect(dialog?.textContent).not.toContain("Finished");
  });

  it("shows a swap's Monero redeem once, at the time the swap finished", async () => {
    const finished = new Date(2026, 9, 30, 12, 30);
    await render(withRedeem(finished.getTime() * 1_000));

    const rows = [...document.querySelectorAll("tbody tr")].map((item) =>
      item.getAttribute("data-testid"),
    );
    expect(rows).toEqual([
      "wallet-activity-pending",
      `wallet-activity-${redeemTxid}`,
      `wallet-activity-${"aa".repeat(32)}`,
      "wallet-activity-refund",
      "wallet-activity-sent",
    ]);

    const redeem = row(redeemTxid).textContent;
    expect(redeem).toContain("Monero redeemed");
    expect(redeem).toContain("Swap");
    expect(redeem).toContain("+141671940000 piconero");
    expect(redeem).not.toContain("Pending");

    const link = row(redeemTxid).querySelector<HTMLAnchorElement>(
      '[data-testid="wallet-activity-explorer"]',
    )!;
    expect(link.href).toMatch(
      new RegExp(`^https://(stagenet\\.)?xmrchain\\.net/tx/${redeemTxid}$`),
    );
  });

  it("marks the Monero redeem of a running swap as pending", async () => {
    await render(withRedeem());

    expect(date(redeemTxid)).toBe("");
    expect(row(redeemTxid).textContent).toContain("Pending");
  });

  it("keeps pending redeems in the order of their Bitcoin transactions", async () => {
    const otherTxid = "dd".repeat(32);
    const second: WalletTransaction = {
      ...transactions[2],
      swap: {
        ...swap,
        swap_id: "swap-2",
        kind: SwapTransactionKind.BitcoinLock,
        transactions: [
          { kind: SwapTransactionKind.BitcoinLock, txid: transactions[2].txid },
          { kind: SwapTransactionKind.MoneroRedeem, txid: otherTxid },
        ],
      },
    };
    await render([withRedeem()[1], second]);
    expect(
      [...document.querySelectorAll("tbody tr")]
        .slice(0, 2)
        .map((item) => item.getAttribute("data-testid")),
    ).toEqual([
      `wallet-activity-${redeemTxid}`,
      `wallet-activity-${otherTxid}`,
    ]);
  });

  it("links every transaction to the block explorer, apart from its details", async () => {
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
    links[1].addEventListener("click", (event) => event.preventDefault());
    await act(async () => links[1].click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("marks the Apollo transaction as the on-chain backup of its swap", async () => {
    const apolloTxid = "bb".repeat(32);
    await render([
      {
        txid: apolloTxid,
        received_sats: 0,
        sent_sats: 1_594,
        fee_sats: 1_594,
        confirmation: {
          type: "Confirmed",
          content: { height: 13, time: seconds(new Date(2026, 9, 30, 11, 50)) },
        },
        swap: {
          ...swap,
          kind: SwapTransactionKind.BitcoinApollo,
          transactions: [
            ...swap.transactions,
            { kind: SwapTransactionKind.BitcoinApollo, txid: apolloTxid },
          ],
        },
      },
    ]);

    const apollo = row(apolloTxid).textContent;
    expect(apollo).toContain("On-chain backup of a swap");
    expect(apollo).toContain("Swap");
    expect(apollo).toContain("−0.00001594 BTC");
    expect(apollo).not.toContain("Sent");

    await click(`wallet-activity-${apolloTxid}`);
    const dialog = document.querySelector(
      '[data-testid="past-swap-details-dialog-swap-1"]',
    );
    expect(dialog?.textContent).toContain("On-chain backup");
    expect(dialog?.querySelector(`[title="${apolloTxid}"]`)).not.toBeNull();
  });
});
