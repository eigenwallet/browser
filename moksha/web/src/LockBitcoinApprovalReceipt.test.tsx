// @vitest-environment jsdom
import { act, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { resolveLockBitcoinApproval } from "gui-shared/components";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { PendingLockBitcoinApprovalRequest } from "gui-shared/models";
import LockBitcoinApprovalReceipt from "./LockBitcoinApprovalReceipt";
import { websiteControlReceived } from "./websiteControl";

vi.mock("gui-shared/components", async (importOriginal) => {
  const actual = await importOriginal<typeof import("gui-shared/components")>();
  return {
    lockBitcoinApprovalTerms: actual.lockBitcoinApprovalTerms,
    useOfferCountdown: () => ({
      expiration: { type: "valid", seconds: 1 },
      timeLeft: 42,
    }),
    resolveLockBitcoinApproval: vi.fn(),
    ...(await import("./testSupport")).displayComponents,
    PromiseInvokeButton: ({
      children,
      disabled,
      onInvoke,
      "data-testid": testId,
    }: {
      children: React.ReactNode;
      disabled?: boolean;
      onInvoke: () => unknown;
      "data-testid"?: string;
    }) => (
      <button
        data-testid={testId}
        disabled={disabled}
        onClick={() => {
          onInvoke();
        }}
      >
        {children}
      </button>
    ),
  };
});

const host = vi.hoisted(() => ({
  usesExtension: false,
  openExtensionWallet: vi.fn(),
}));
vi.mock("./extensionTransport", () => host);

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
  it.each([
    [{}, "2500000 sats", false],
    [{ btc_apollo_fee: 1_500 }, "2501500 sats", true],
  ] as const)(
    "states the total that leaves the wallet: the lock, its network fee and any backup fee (%o)",
    (overrides, total, backupFee) => {
      const markup = renderToStaticMarkup(
        <LockBitcoinApprovalReceipt request={offer(overrides)} />,
      );

      expect(markup).toContain("You send");
      expect(markup).toContain(total);
      expect(markup.includes("On-chain backup fee")).toBe(backupFee);
      if (backupFee) expect(markup).toContain("1500 sats");
    },
  );

  it.each([
    [
      {
        website_origin: "https://shop.example",
        bitcoin_refund_address: "tb1qrefund",
      },
      true,
    ],
    [{}, false],
  ] as const)(
    "names the requesting site and its refund address only when it chose one (%o)",
    (context, shown) => {
      const markup = renderToStaticMarkup(
        <LockBitcoinApprovalReceipt request={offer({})} context={context} />,
      );

      expect(markup.includes("Initiated on")).toBe(shown);
      expect(markup.includes("Bitcoin refund address")).toBe(shown);
      if (!shown) return;
      expect(markup).toContain("https://shop.example");
      expect(markup.replace(/<[^>]*>/g, "")).toContain("tb1qrefund");
    },
  );

  it.each([
    [2_490_000, 0, "Full refund if the swap fails", null],
    [2_490_000, 249_000, "Refund of 90% if the swap fails", "10% anti-spam deposit"],
    [
      10_000_000,
      250_000,
      "Refund of 97.5% if the swap fails",
      "2.5% anti-spam deposit",
    ],
  ] as const)(
    "splits a %d sats lock with a %d sats anti-spam deposit",
    (btc_lock_amount, btc_amnesty_amount, refund, deposit) => {
      const markup = renderToStaticMarkup(
        <LockBitcoinApprovalReceipt
          request={offer({ btc_lock_amount, btc_amnesty_amount })}
        />,
      );

      expect(markup).toContain(refund);
      if (deposit === null) {
        expect(markup).not.toContain("anti-spam deposit");
        return;
      }
      expect(markup).toContain(deposit);
      expect(markup).not.toContain("Full refund");
    },
  );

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

async function mounted(ui: ReactNode) {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.mocked(resolveLockBitcoinApproval).mockClear();
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(ui));
  return {
    container,
    confirm: () =>
      container.querySelector<HTMLButtonElement>(
        '[data-testid="lock-bitcoin-confirm"]',
      )!,
    stop: async () => {
      await act(async () => root.unmount());
      vi.useRealTimers();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    },
  };
}

describe("the approval guard", () => {
  function ContinueThenOffer() {
    const [offered, setOffered] = useState(false);
    return offered ? (
      <LockBitcoinApprovalReceipt request={offer({})} />
    ) : (
      <button data-testid="continue" onClick={() => setOffered(true)}>
        Continue
      </button>
    );
  }

  it("does not let a fast double click on Continue approve the offer", async () => {
    const page = await mounted(<ContinueThenOffer />);
    try {
      await act(async () =>
        page.container
          .querySelector<HTMLButtonElement>('[data-testid="continue"]')!
          .click(),
      );
      await act(async () => vi.advanceTimersByTime(200));
      await act(async () => page.confirm().click());
      expect(resolveLockBitcoinApproval).not.toHaveBeenCalled();
      expect(page.confirm().disabled).toBe(true);

      await act(async () => vi.advanceTimersByTime(799));
      expect(page.confirm().disabled).toBe(true);
      await act(async () => vi.advanceTimersByTime(1));
      expect(page.confirm().disabled).toBe(false);
    } finally {
      await page.stop();
    }
  });

  it("does not run down behind a website's request, and restarts after it", async () => {
    const answer = async () => {};
    const review = {
      id: "review",
      origin: "https://site.test",
      command: {
        cmd: "cancel_swap",
        args: { swap_id: "swap", disable_auto_resume: true },
      },
    } as const;
    await act(async () => websiteControlReceived(review, answer));
    const page = await mounted(
      <LockBitcoinApprovalReceipt request={offer({})} />,
    );
    try {
      await act(async () => vi.advanceTimersByTime(5_000));
      expect(page.confirm().disabled).toBe(true);

      await act(async () => websiteControlReceived(null, answer));
      expect(page.confirm().disabled).toBe(true);
      await act(async () => vi.advanceTimersByTime(999));
      expect(page.confirm().disabled).toBe(true);
      await act(async () => vi.advanceTimersByTime(1));
      expect(page.confirm().disabled).toBe(false);

      await act(async () => websiteControlReceived(review, answer));
      expect(page.confirm().disabled).toBe(true);
    } finally {
      await act(async () => websiteControlReceived(null, answer));
      await page.stop();
    }
  });
});

it("shows a website only that the offer waits in the extension", () => {
  host.usesExtension = true;
  const markup = renderToStaticMarkup(
    <LockBitcoinApprovalReceipt
      request={offer({ monero_receive_pool: [], xmr_receive_amount: 7_000 })}
    />,
  );
  host.usesExtension = false;
  expect(markup).toContain("Swap offer");
  expect(markup).toContain("Accept offer in extension");
  for (const detail of [
    "Swap amount",
    "You send",
    "You receive",
    "piconero",
    "Monero receiving addresses",
    "The swap takes",
  ])
    expect(markup).not.toContain(detail);
});

it("opens the extension from the white offer button without approving on the website", async () => {
  host.usesExtension = true;
  const page = await mounted(
    <LockBitcoinApprovalReceipt request={offer({})} />,
  );
  try {
    const button = page.container.querySelector<HTMLButtonElement>(
      '[data-testid="accept-offer-in-extension"]',
    )!;
    expect(button.textContent).toBe("Accept offer in extension");
    expect(page.container.textContent).not.toContain("Verify these terms");
    await act(async () => button.click());
    expect(host.openExtensionWallet).toHaveBeenCalledOnce();
    expect(resolveLockBitcoinApproval).not.toHaveBeenCalled();
  } finally {
    host.usesExtension = false;
    await page.stop();
  }
});
