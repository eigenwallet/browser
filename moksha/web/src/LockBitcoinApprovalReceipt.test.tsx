import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { PendingLockBitcoinApprovalRequest } from "gui-shared/models";
import LockBitcoinApprovalReceipt from "./LockBitcoinApprovalReceipt";

vi.mock("gui-shared/components", async (importOriginal) => {
  const actual = await importOriginal<typeof import("gui-shared/components")>();
  return {
    lockBitcoinApprovalTerms: actual.lockBitcoinApprovalTerms,
    useOfferCountdown: () => ({
      expiration: { type: "valid", seconds: 1 },
      timeLeft: 42,
    }),
    resolveLockBitcoinApproval: vi.fn(),
    SatsAmount: ({ amount }: { amount: number }) => <span>{amount} sats</span>,
    PiconeroAmount: ({ amount }: { amount: number }) => (
      <span>{amount} piconero</span>
    ),
    MoneroIcon: () => null,
    PromiseInvokeButton: ({ children }: { children: React.ReactNode }) => (
      <button>{children}</button>
    ),
  };
});

function offer(
  overrides: Partial<PendingLockBitcoinApprovalRequest["request"]["content"]>,
): PendingLockBitcoinApprovalRequest {
  return {
    request_id: "offer",
    request: {
      type: "LockBitcoin",
      content: {
        btc_lock_amount: 2_490_000,
        btc_network_fee: 10_000,
        xmr_receive_amount: 1_000_000_000_000,
        monero_receive_pool: [
          { address: "own", percentage: 1, label: "user address" },
        ],
        swap_id: "swap",
        btc_amnesty_amount: 0,
        has_full_refund_signature: true,
        cancel_timelock: 72,
        punish_timelock: 144,
        ...overrides,
      },
    },
    request_status: { state: "Pending", content: { expiration_ts: 1 } },
  } as PendingLockBitcoinApprovalRequest;
}

describe("LockBitcoinApprovalReceipt", () => {
  it("states the total that leaves the wallet: the lock plus its fee", () => {
    const markup = renderToStaticMarkup(
      <LockBitcoinApprovalReceipt request={offer({})} />,
    );

    expect(markup).toContain("Total from your wallet");
    expect(markup).toContain("2500000 sats");
    expect(markup).toContain("Offer ends in 42 s");
  });

  it("states no market rate and no refund guarantee", () => {
    const markup = renderToStaticMarkup(
      <LockBitcoinApprovalReceipt request={offer({})} />,
    );

    expect(markup).not.toMatch(/market/i);
    expect(markup).toContain("Full refund if the swap fails");
    expect(markup).not.toContain("(guaranteed)");
    expect(markup).not.toContain("anti-spam deposit");
  });

  it("splits the refund when part of the lock is an anti-spam deposit", () => {
    const markup = renderToStaticMarkup(
      <LockBitcoinApprovalReceipt
        request={offer({ btc_amnesty_amount: 249_000 })}
      />,
    );

    expect(markup).toContain("Refund of 90% if the swap fails");
    expect(markup).toContain("10% anti-spam deposit");
    expect(markup).not.toContain("Full refund");
  });

  it("leads with the largest Monero share and lists the others", () => {
    const markup = renderToStaticMarkup(
      <LockBitcoinApprovalReceipt
        request={offer({
          monero_receive_pool: [
            { address: "tip", percentage: 0.1, label: "Tip" },
            { address: "own", percentage: 0.9, label: "user address" },
          ],
        })}
      />,
    );

    const receive = markup.indexOf('data-testid="lock-bitcoin-receive"');
    expect(markup.slice(receive)).toMatch(/^[^<]*><span>900000000000 piconero/);
    expect(markup).toContain("Tip");
    expect(markup).toContain("100000000000 piconero");
  });
});
