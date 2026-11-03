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
    SatsAmount: ({ amount }: { amount: number }) => <span>{amount} sats</span>,
    PiconeroAmount: ({ amount }: { amount: number }) => (
      <span>{amount} piconero</span>
    ),
    MoneroIcon: () => null,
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
  it("states the total that leaves the wallet: the lock plus its network fee", () => {
    const markup = renderToStaticMarkup(
      <LockBitcoinApprovalReceipt request={offer({})} />,
    );

    expect(markup).toContain("Total from your wallet");
    expect(markup).toContain("2500000 sats");
    expect(markup).toContain("Offer ends in 42 s");
  });

  it("adds the on-chain backup fee to the total when the swap has one", () => {
    const markup = renderToStaticMarkup(
      <LockBitcoinApprovalReceipt request={offer({ btc_apollo_fee: 1_500 })} />,
    );

    expect(markup).toContain("On-chain backup fee");
    expect(markup).toContain("1500 sats");
    expect(markup).toContain("2501500 sats");
    expect(
      renderToStaticMarkup(<LockBitcoinApprovalReceipt request={offer({})} />),
    ).not.toContain("On-chain backup fee");
  });

  it("names the requesting site and the refund address it chose", () => {
    const markup = renderToStaticMarkup(
      <LockBitcoinApprovalReceipt
        request={offer({})}
        context={{
          website_origin: "https://shop.example",
          bitcoin_refund_address: "tb1qrefund",
        }}
      />,
    );

    expect(markup).toContain("Initiated on");
    expect(markup).toContain("https://shop.example");
    expect(markup).toContain("Bitcoin refund address");
    expect(markup).toContain("tb1qrefund");
  });

  it("shows neither when the wallet started the swap and refunds to itself", () => {
    const markup = renderToStaticMarkup(
      <LockBitcoinApprovalReceipt request={offer({})} context={{}} />,
    );

    expect(markup).not.toContain("Initiated on");
    expect(markup).not.toContain("Bitcoin refund address");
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

  it("does not round the refund share up", () => {
    const markup = renderToStaticMarkup(
      <LockBitcoinApprovalReceipt
        request={offer({
          btc_lock_amount: 10_000_000,
          btc_amnesty_amount: 250_000,
        })}
      />,
    );

    expect(markup).toContain("Refund of 97.5% if the swap fails");
    expect(markup).toContain("2.5% anti-spam deposit");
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

it("does not approve final spending until the offer has been focused for a second", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const originalScroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  const confirm = () =>
    container.querySelector<HTMLButtonElement>(
      '[data-testid="lock-bitcoin-confirm"]',
    )!;
  vi.mocked(resolveLockBitcoinApproval).mockClear();
  try {
    await act(async () =>
      root.render(<LockBitcoinApprovalReceipt request={offer({})} />),
    );
    await act(async () => confirm().click());
    expect(resolveLockBitcoinApproval).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(1000));
    await act(async () => confirm().click());
    expect(resolveLockBitcoinApproval).toHaveBeenCalledTimes(1);
    expect(resolveLockBitcoinApproval).toHaveBeenCalledWith("offer", true);
    focus.mockReturnValue(false);
    await act(async () => window.dispatchEvent(new Event("blur")));
    expect(confirm().disabled).toBe(true);
    expect(
      container.querySelector<HTMLButtonElement>(
        '[data-testid="lock-bitcoin-deny"]',
      )!.disabled,
    ).toBe(false);
  } finally {
    await act(async () => root.unmount());
    HTMLElement.prototype.scrollIntoView = originalScroll;
    focus.mockRestore();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

describe("the approval guard", () => {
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

it("shows a website the whole amount without any address", () => {
  host.usesExtension = true;
  const markup = renderToStaticMarkup(
    <LockBitcoinApprovalReceipt
      request={offer({ monero_receive_pool: [], xmr_receive_amount: 7_000 })}
    />,
  );
  host.usesExtension = false;
  expect(markup).not.toContain("Monero receiving addresses");
  expect(markup).toContain("7000 piconero");
});

it("opens the extension from the white offer button without approving on the website", async () => {
  host.usesExtension = true;
  const originalScroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(resolveLockBitcoinApproval).mockClear();
  try {
    await act(async () =>
      root.render(<LockBitcoinApprovalReceipt request={offer({})} />),
    );
    const button = container.querySelector<HTMLButtonElement>(
      '[data-testid="accept-offer-in-extension"]',
    )!;
    expect(button.textContent).toBe("Accept offer in extension");
    expect(container.textContent).not.toContain("Verify these terms");
    await act(async () => button.click());
    expect(host.openExtensionWallet).toHaveBeenCalledOnce();
    expect(resolveLockBitcoinApproval).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.usesExtension = false;
    HTMLElement.prototype.scrollIntoView = originalScroll;
    vi.unstubAllGlobals();
  }
});
