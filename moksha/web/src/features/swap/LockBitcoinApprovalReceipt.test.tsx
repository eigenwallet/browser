// @vitest-environment jsdom
import { act, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { resolveLockBitcoinApproval } from "gui-shared/components";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { PendingLockBitcoinApprovalRequest } from "gui-shared/models";
import LockBitcoinApprovalReceipt from "./LockBitcoinApprovalReceipt";
import { store } from "@/state/store";

vi.mock("gui-shared/components", async (importOriginal) => {
  const actual = await importOriginal<typeof import("gui-shared/components")>();
  return {
    GroupedAddress: actual.GroupedAddress,
    lockBitcoinApprovalTerms: actual.lockBitcoinApprovalTerms,
    resolveLockBitcoinApproval: vi.fn(),
    ...(await import("@/shared/test/testSupport")).displayComponents,
  };
});

vi.mock("@/state/store", async () => {
  const { configureStore } = await import("@reduxjs/toolkit");
  const { useSyncExternalStore } = await import("react");
  const { websitesSlice } = await import("@/state/websitesSlice");
  const { devAlertsSlice } = await import("@/state/devAlertsSlice");
  const store = configureStore({
    reducer: {
      websites: websitesSlice.reducer,
      devAlerts: devAlertsSlice.reducer,
    },
  });
  return {
    store,
    useBrowserSelector: <T,>(
      select: (state: ReturnType<typeof store.getState>) => T,
    ) => {
      const read = () => select(store.getState());
      return useSyncExternalStore(store.subscribe, read, read);
    },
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
    request_status: {
      state: "Pending",
      content: { expiration_ts: Math.floor(Date.now() / 1_000) + 60 },
    },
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

  it("keeps both figures above the buttons outside the scrolling body", async () => {
    const page = await mounted(
      <LockBitcoinApprovalReceipt
        request={offer({ monero_receive_pool: [] })}
      />,
    );
    try {
      const frame = page.container.querySelector(
        '[data-testid="lock-bitcoin-receipt"]',
      )!;
      const footer = frame.lastElementChild!;
      const body = footer.previousElementSibling!;
      const summary = footer.firstElementChild!;
      expect(body.textContent).toContain("Swap amount");
      expect(footer.contains(page.confirm())).toBe(true);
      for (const [id, label, amount] of [
        ["lock-bitcoin-total", "You send", "2500000 sats"],
        ["lock-bitcoin-receive", "You receive", "1000000000000 piconero"],
      ]) {
        const selector = `[data-testid="${id}"]`;
        expect(page.container.querySelectorAll(selector)).toHaveLength(1);
        expect(body.querySelector(selector)).toBeNull();
        expect(summary.textContent).toContain(label);
        expect(summary.querySelector(selector)?.textContent).toBe(amount);
      }
    } finally {
      await page.stop();
    }
  });

  it("summarizes the largest Monero share and lists the others", async () => {
    const page = await mounted(
      <LockBitcoinApprovalReceipt
        request={offer({
          monero_receive_pool: [
            { address: "tip", percentage: 0.1, label: "Tip" },
            { address: "own", percentage: 0.9, label: "user address" },
          ],
        })}
      />,
    );

    try {
      const receive = page.container.querySelector(
        '[data-testid="lock-bitcoin-receive"]',
      );
      expect(receive?.textContent).toBe("900000000000 piconero");
      expect(page.container.textContent).toContain("Tip");
      expect(page.container.textContent).toContain("100000000000 piconero");
    } finally {
      await page.stop();
    }
  });

  it("shows a Monero share without float noise", () => {
    const markup = renderToStaticMarkup(
      <LockBitcoinApprovalReceipt
        request={offer({
          monero_receive_pool: [
            { address: "tip", percentage: 0.07, label: "Tip" },
            { address: "own", percentage: 0.93, label: "user address" },
          ],
        })}
      />,
    );

    expect(markup.match(/\(([\d.]+)%\)/g)).toEqual([
      "(93%)",
      "(7%)",
      "(7%)",
    ]);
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
});

it.each([0, 1])(
  "keeps approval disabled for an invalid or elapsed deadline of %i",
  async (seconds) => {
    const request = offer({});
    if (request.request_status.state !== "Pending") throw new Error("pending");
    request.request_status.content.expiration_ts = seconds;
    const page = await mounted(<LockBitcoinApprovalReceipt request={request} />);
    try {
      await act(async () => vi.advanceTimersByTime(1_000));
      expect(page.confirm().disabled).toBe(true);
    } finally {
      await page.stop();
    }
  },
);

it("checks expiry even when the countdown has not ticked", async () => {
  const request = offer({});
  if (request.request_status.state !== "Pending") throw new Error("pending");
  const page = await mounted(<LockBitcoinApprovalReceipt request={request} />);
  try {
    await act(async () => vi.advanceTimersByTime(1_000));
    expect(page.confirm().disabled).toBe(false);
    vi.setSystemTime(request.request_status.content.expiration_ts * 1_000);
    await act(async () => page.confirm().click());
    expect(resolveLockBitcoinApproval).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(250));
    expect(page.confirm().disabled).toBe(true);
    const cancel = page.container.querySelector<HTMLButtonElement>(
      '[data-testid="lock-bitcoin-deny"]',
    );
    expect(cancel?.disabled).toBe(false);
  } finally {
    await page.stop();
  }
});

it("counts the offer down to its expiry", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(100_500);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const request = offer({});
  if (request.request_status.state !== "Pending") throw new Error("pending");
  request.request_status.content.expiration_ts = 103;
  const container = document.createElement("div");
  const root = createRoot(container);
  const expiry = () =>
    container.querySelector('[data-testid="lock-bitcoin-expiry"]')!
      .textContent;
  try {
    await act(async () =>
      root.render(<LockBitcoinApprovalReceipt request={request} />),
    );
    expect(expiry()).toBe("Offer ends in 3 s");
    await act(async () => vi.advanceTimersByTime(500));
    expect(expiry()).toBe("Offer ends in 2 s");
    await act(async () => vi.advanceTimersByTime(5_000));
    expect(expiry()).toBe("Offer ends in 0 s");
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
