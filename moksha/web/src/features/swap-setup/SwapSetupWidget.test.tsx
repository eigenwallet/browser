// @vitest-environment jsdom
import { configureStore } from "@reduxjs/toolkit";
import { BitcoinLockEstimatePurpose, type BidQuote } from "gui-shared/models";
import { SnackbarProvider } from "notistack";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bitcoinLockSlice } from "@/state/bitcoinLockSlice";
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
vi.mock("@/engine-client/extensionTransport", () => ({
  usesExtension: false,
  openExtensionWallet: vi.fn(),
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
