// @vitest-environment jsdom
import { configureStore } from "@reduxjs/toolkit";
import {
  BitcoinLockEstimatePurpose,
  type BidQuote,
  type BitcoinLockAmountInput,
} from "gui-shared/models";
import { ratesReducer, settingsReducer } from "gui-shared/store";
import { SnackbarProvider } from "notistack";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  bitcoinLockEstimateRequested,
  bitcoinLockEstimateWanted,
  bitcoinLockSlice,
  setBitcoinAmountInput,
} from "@/state/bitcoinLockSlice";
import {
  browserSettingsSlice,
  setMoneroAddress,
} from "@/state/browserSettingsSlice";
import { swapCardsSlice } from "@/state/swapCardsSlice";
import { swapsSlice } from "@/state/swapsSlice";
import { walletSlice } from "@/state/walletSlice";
import { engineEvent } from "@/protocol/engineEvent";
import { requestBitcoinLockEstimate } from "@/engine-client/engine";
import type { EngineState } from "@/engine-client/useEngine";
import { SwapSetupSkeleton, SwapSetupWidget } from "./swapSetupViews";

vi.mock("@/state/store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));
vi.mock("@/engine-client/engine", () => ({
  requestBitcoinLockEstimate: vi.fn(),
}));
const quote: BidQuote = {
  price: 1_000_000,
  min_quantity: 10_000,
  max_quantity: 100_000,
  refund_policy: { type: "FullRefund" },
};

function form() {
  const store = configureStore({
    reducer: {
      bitcoinLock: bitcoinLockSlice.reducer,
      browserSettings: browserSettingsSlice.reducer,
      swapCards: swapCardsSlice.reducer,
      swaps: swapsSlice.reducer,
      wallet: walletSlice.reducer,
      rates: ratesReducer,
      settings: settingsReducer,
    },
  });
  store.dispatch(
    engineEvent({
      channelName: "BitcoinWalletStatus",
      event: {
        confirmed_sats: 0,
        pending_sats: 0,
        max_giveable_sats: 0,
        max_giveable_fee_sats: 0,
        address: "tb1qwallet",
        chain_height: 100,
      },
    }),
  );
  return store;
}

const engine = {
  run: vi.fn(async () => undefined),
  lifecycle: { phase: "ready" },
  wallet: null,
  activeWalletOperation: null,
} as unknown as EngineState;

async function render(store: ReturnType<typeof form>, ui: ReactNode) {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  await act(async () =>
    root.render(
      <Provider store={store}>
        <SnackbarProvider>{ui}</SnackbarProvider>
      </Provider>,
    ),
  );
  const byTestId = <T extends HTMLElement>(id: string) =>
    element.querySelector<T>(`[data-testid="${id}"]`);
  return {
    element,
    byTestId,
    stop: async () => {
      await act(async () => root.unmount());
      element.remove();
    },
  };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(requestBitcoinLockEstimate).mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("draws the skeleton without the test IDs of the live form", async () => {
  const page = await render(form(), <SwapSetupSkeleton />);
  try {
    for (const id of ["swap-sats", "xmr-address", "swap-start", "swap-lock-fee"])
      expect(page.byTestId(id)).toBeNull();
    const start = page.element.querySelector("button[disabled]");
    expect(start?.textContent).toBe("Swap BTC for XMR");
    expect(requestBitcoinLockEstimate).not.toHaveBeenCalled();
  } finally {
    await page.stop();
  }
});

it("asks for the estimates of the maker's bounds and of a typed amount", async () => {
  const store = form();
  const page = await render(
    store,
    <SwapSetupWidget engine={engine} quote={quote} />,
  );
  try {
    expect(requestBitcoinLockEstimate).toHaveBeenCalledWith(
      BitcoinLockEstimatePurpose.Min,
      { type: "Locked", content: { lock_sats: 10_000 } },
    );
    expect(requestBitcoinLockEstimate).toHaveBeenCalledWith(
      BitcoinLockEstimatePurpose.Max,
      { type: "Locked", content: { lock_sats: 100_000 } },
    );

    const amount = page.byTestId<HTMLInputElement>("swap-sats")!;
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    await act(async () => {
      setValue.call(amount, "0.0005");
      amount.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(store.getState().bitcoinLock.bitcoinAmountInput).toBe("0.0005");
    expect(requestBitcoinLockEstimate).toHaveBeenCalledWith(
      BitcoinLockEstimatePurpose.Entered,
      { type: "Entered", content: { entered_sats: 50_000 } },
    );
  } finally {
    await page.stop();
  }
});

it("marks the missing fields and says what is missing when the start is pressed", async () => {
  const store = form();
  store.dispatch(setMoneroAddress(""));
  const page = await render(
    store,
    <SwapSetupWidget engine={engine} quote={quote} />,
  );
  try {
    const address = page.byTestId<HTMLInputElement>("xmr-address")!;
    expect(address.getAttribute("aria-invalid")).toBe("false");

    await act(async () => page.byTestId<HTMLButtonElement>("swap-start")!.click());

    expect(address.getAttribute("aria-invalid")).toBe("true");
    expect(
      page.byTestId<HTMLInputElement>("swap-sats")!.getAttribute("aria-invalid"),
    ).toBe("true");
    expect(document.body.textContent).toContain(
      "Enter the Bitcoin amount you want to swap.",
    );
    expect(page.byTestId("swap-lock-fee")?.textContent).toContain(
      "Estimating…",
    );
  } finally {
    await page.stop();
  }
});

function engineAnswers(store: ReturnType<typeof form>, holdMaximum = false) {
  const feeSats = 1_234;
  const heldMaximum: (() => void)[] = [];
  vi.mocked(requestBitcoinLockEstimate).mockImplementation(
    (purpose: BitcoinLockEstimatePurpose, input: BitcoinLockAmountInput) => {
      const query_id = crypto.randomUUID();
      store.dispatch(bitcoinLockEstimateWanted({ purpose, input }));
      store.dispatch(
        bitcoinLockEstimateRequested({ purpose, request_id: query_id }),
      );
      const lock_sats =
        input.type === "Locked"
          ? input.content.lock_sats
          : input.content.entered_sats - feeSats;
      const answer = () =>
        store.dispatch(
          engineEvent({
            channelName: "BitcoinLockAmountEstimate",
            event: {
              query_id,
              purpose,
              entered_sats: lock_sats + feeSats,
              lock_sats,
              fee_sats: feeSats,
            },
          }),
        );
      if (holdMaximum && purpose === BitcoinLockEstimatePurpose.Max)
        heldMaximum.push(answer);
      else answer();
    },
  );
  return () => heldMaximum.splice(0).forEach((answer) => answer());
}

it("keeps the balance button focused and explains why it cannot act", async () => {
  const store = form();
  engineAnswers(store);
  const page = await render(
    store,
    <SwapSetupWidget engine={engine} quote={quote} />,
  );
  try {
    const balance = page.byTestId<HTMLButtonElement>("swap-amount-balance")!;
    const amount = page.byTestId<HTMLInputElement>("swap-sats")!;
    const updateWallet = async (lock: number) => {
      await act(async () =>
        store.dispatch(
          engineEvent({
            channelName: "BitcoinWalletStatus",
            event: {
              ...store.getState().wallet.bitcoin!,
              confirmed_sats: lock + 1_234,
              max_giveable_sats: lock,
              max_giveable_fee_sats: 1_234,
            },
          }),
        ),
      );
    };
    const reason = () =>
      document.getElementById(balance.getAttribute("aria-describedby")!)
        ?.textContent;

    expect(
      Array.from(
        page.element.querySelectorAll('[data-testid^="swap-amount-"]'),
        (button) => button.getAttribute("data-testid"),
      ),
    ).toEqual(["swap-amount-min", "swap-amount-balance", "swap-amount-max"]);
    await act(async () => balance.focus());
    expect(document.activeElement).toBe(balance);
    expect(reason()).toBe("Your Bitcoin wallet is empty.");

    await updateWallet(50_000);
    await act(async () => balance.click());
    expect(amount.value).toBe("0.00051234");
    expect(balance.getAttribute("aria-pressed")).toBe("true");

    await updateWallet(9_999);
    expect(document.activeElement).toBe(balance);
    expect(balance.getAttribute("aria-disabled")).toBe("true");
    expect(reason()).toBe("Your balance is below the maker's minimum.");
    await act(async () => balance.click());
    expect(amount.value).toBe("0.00051234");

    await updateWallet(100_001);
    expect(reason()).toBe("Your balance is above the maker's maximum.");
  } finally {
    vi.mocked(requestBitcoinLockEstimate).mockReset();
    await page.stop();
  }
});

it("fills in the round total of the maker's minimum, by default and on a tap", async () => {
  const store = form();
  engineAnswers(store);
  const page = await render(
    store,
    <SwapSetupWidget engine={engine} quote={quote} />,
  );
  try {
    const amount = () => page.byTestId<HTMLInputElement>("swap-sats")!;
    const chip = () => page.byTestId<HTMLButtonElement>("swap-amount-min")!;
    expect(chip().textContent).toBe("Min 0.000162 BTC");
    expect(amount().value).toBe("0.000162");
    expect(amount().getAttribute("aria-invalid")).toBe("false");

    await act(async () => store.dispatch(setBitcoinAmountInput("0.0005")));
    await act(async () => chip().click());

    expect(amount().value).toBe("0.000162");
    expect(amount().getAttribute("aria-invalid")).toBe("false");
    expect(chip().getAttribute("aria-pressed")).toBe("true");
  } finally {
    vi.mocked(requestBitcoinLockEstimate).mockReset();
    await page.stop();
  }
});

it("starts an empty wallet at the round minimum when the maximum answers last", async () => {
  const store = form();
  const answerMaximum = engineAnswers(store, true);
  const page = await render(
    store,
    <SwapSetupWidget engine={engine} quote={quote} />,
  );
  try {
    const amount = () => page.byTestId<HTMLInputElement>("swap-sats")!;
    expect(amount().value).toBe("");

    await act(async () => answerMaximum());
    expect(amount().value).toBe("0.000162");
  } finally {
    vi.mocked(requestBitcoinLockEstimate).mockReset();
    await page.stop();
  }
});

it("shows the refusal of an amount in the place of the label, once it stands", async () => {
  const store = form();
  engineAnswers(store);
  const page = await render(
    store,
    <SwapSetupWidget engine={engine} quote={quote} />,
  );
  vi.useFakeTimers();
  try {
    const amount = page.byTestId<HTMLInputElement>("swap-sats")!;
    const panel = amount.closest("[data-setup-target]")!;
    expect(page.byTestId("swap-amount-message")).toBeNull();
    expect(panel.textContent).toContain("You pay");
    expect(amount.getAttribute("aria-describedby")).toBeNull();

    await act(async () => store.dispatch(setBitcoinAmountInput("0.00005")));

    expect(amount.getAttribute("aria-invalid")).toBe("true");
    expect(page.byTestId("swap-amount-message")).toBeNull();

    await act(async () => vi.advanceTimersByTime(500));

    const message = page.byTestId("swap-amount-message")!;
    const refusal = message.textContent;
    expect(refusal).not.toBe("");
    expect(panel.textContent).not.toContain("You pay");
    const described = document.getElementById(
      amount.getAttribute("aria-describedby")!,
    )!;
    expect(described.textContent).toBe(refusal);

    vi.mocked(requestBitcoinLockEstimate).mockImplementation(
      (purpose, input) => {
        store.dispatch(bitcoinLockEstimateWanted({ purpose, input }));
        store.dispatch(
          bitcoinLockEstimateRequested({ purpose, request_id: "pending" }),
        );
      },
    );
    await act(async () => store.dispatch(setBitcoinAmountInput("0.0005")));
    expect(
      store.getState().bitcoinLock.bitcoinLockEstimateStatus[
        BitcoinLockEstimatePurpose.Entered
      ]?.type,
    ).toBe("pending");
    await act(async () => vi.advanceTimersByTime(499));
    expect(page.byTestId("swap-amount-message")?.textContent).toBe(refusal);
    expect(amount.getAttribute("aria-invalid")).toBe("true");

    await act(async () => vi.advanceTimersByTime(1));
    expect(page.byTestId("swap-amount-message")).toBeNull();
    expect(amount.getAttribute("aria-invalid")).toBe("false");

    for (const typed of ["0.0", "0.00", "0.000"]) {
      await act(async () => store.dispatch(setBitcoinAmountInput(typed)));
      await act(async () => vi.advanceTimersByTime(300));
      expect(page.byTestId("swap-amount-message")).toBeNull();
    }
    await act(async () => vi.advanceTimersByTime(200));
    expect(page.byTestId("swap-amount-message")).not.toBeNull();

    engineAnswers(store);
    await act(async () => store.dispatch(setBitcoinAmountInput("0.0006")));
    expect(page.byTestId("swap-amount-message")).toBeNull();
    expect(panel.textContent).toContain("You pay");

    await act(async () => store.dispatch(setBitcoinAmountInput("0.002")));
    expect(page.byTestId("swap-amount-message")).toBeNull();
    await act(async () => vi.advanceTimersByTime(500));
    const maximum = page.byTestId("swap-amount-message")?.textContent;
    expect(maximum).toContain("maximum");

    vi.mocked(requestBitcoinLockEstimate).mockImplementation(
      (purpose, input) => {
        store.dispatch(bitcoinLockEstimateWanted({ purpose, input }));
        store.dispatch(
          bitcoinLockEstimateRequested({ purpose, request_id: "again" }),
        );
      },
    );
    await act(async () =>
      store.dispatch(
        engineEvent({
          channelName: "BitcoinWalletStatus",
          event: {
            confirmed_sats: 1,
            pending_sats: 0,
            max_giveable_sats: 0,
            max_giveable_fee_sats: 0,
            address: "tb1qwallet",
            chain_height: 101,
          },
        }),
      ),
    );
    expect(
      store.getState().bitcoinLock.bitcoinLockEstimates[
        BitcoinLockEstimatePurpose.Entered
      ],
    ).toBeUndefined();
    await act(async () => vi.advanceTimersByTime(600));
    expect(page.byTestId("swap-amount-message")?.textContent).toBe(maximum);

    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    await act(async () => {
      setValue.call(amount, "");
      amount.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(amount.value).toBe("");
    expect(page.byTestId("swap-amount-message")).toBeNull();
  } finally {
    vi.useRealTimers();
    vi.mocked(requestBitcoinLockEstimate).mockReset();
    await page.stop();
  }
});
