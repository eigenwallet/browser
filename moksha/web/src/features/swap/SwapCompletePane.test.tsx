import {
  SwapTransactionKind,
  type WalletTransactionSwap,
} from "gui-shared/models";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import SwapCompletePane, { formatSwapDuration } from "./SwapCompletePane";

vi.mock(
  "gui-shared/components",
  async () => (await import("@/shared/test/testSupport")).displayComponents,
);

const MINUTE = 60e6;
const amounts = { btc_amount: 109_000, xmr_amount: 241_700_000_000 };
const redeemTxid =
  "7a3f91c04be2d6a81f9c3e57d0b2a4c6e8f1023d5b7a9c1e3f5d7b9a1c3ec91e";
const stored: WalletTransactionSwap = {
  swap_id: "done-swap",
  maker_peer_id: "maker",
  kind: SwapTransactionKind.MoneroRedeem,
  btc_amount: amounts.btc_amount,
  xmr_amount: amounts.xmr_amount,
  state_name: "xmr is redeemed",
  finished_at_micros: 1_000 * MINUTE + 43 * MINUTE,
  transactions: [],
  monero_receive_address: "address",
  states: [
    { state_name: "swap setup completed", entered_at_micros: 1_000 * MINUTE },
    {
      state_name: "xmr is redeemed",
      entered_at_micros: 1_000 * MINUTE + 43 * MINUTE,
    },
  ],
};

function render(record: WalletTransactionSwap | null, txid: string | null) {
  return renderToStaticMarkup(
    <SwapCompletePane
      swapId="done-swap"
      amounts={amounts}
      stored={record}
      redeemTxid={txid}
    />,
  );
}

describe("formatSwapDuration", () => {
  it("rounds to whole minutes", () => {
    expect(formatSwapDuration(0, 20e6)).toBe("Under a minute");
    expect(formatSwapDuration(0, 43 * MINUTE + 20e6)).toBe("43 min");
    expect(formatSwapDuration(0, 60 * MINUTE)).toBe("1 h");
    expect(formatSwapDuration(0, 72 * MINUTE)).toBe("1 h 12 min");
  });

  it("refuses a swap that finished before it started", () => {
    expect(() => formatSwapDuration(MINUTE * 2, 0)).toThrow(
      "finished at 0 before it started",
    );
  });
});

describe("SwapCompletePane", () => {
  it("shows the amounts, the time taken and the redeem transaction", () => {
    const html = render(stored, redeemTxid);

    expect(html).toContain("Traded");
    expect(html).toContain("109000 sats");
    expect(html).toContain("241700000000 piconero");
    expect(html).toContain("Complete");
    expect(html).toContain("Took");
    expect(html).toContain("43 min");
    expect(html).toContain("7a3f…c91e");
    expect(html).toContain(`/${redeemTxid}`);
  });

  it.each([
    ["the time taken until the wallet record has it", null, redeemTxid, "Took"],
    [
      "the redeem row without a redeem transaction",
      stored,
      null,
      "Redeem transaction",
    ],
  ] as const)("leaves out %s", (_, record, txid, missing) => {
    const html = render(record, txid);

    expect(html).toContain("241700000000 piconero");
    expect(html).not.toContain(missing);
  });
});
