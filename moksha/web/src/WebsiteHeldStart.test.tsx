// @vitest-environment jsdom
import { configureStore } from "@reduxjs/toolkit";
import {
  BitcoinLockEstimatePurpose,
  SwapDriverKind,
  SwapDriverPhase,
  SwapSetupErrorKind,
} from "gui-shared/models";
import {
  p2pReducer,
  ratesReducer,
  rpcReducer,
  settingsReducer,
} from "gui-shared/store";
import { SnackbarProvider } from "notistack";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SwapPage, WebsiteStartSync } from "./BrowserTakerPage";
import browserSwapsReducer, {
  swapDriversReceived,
  websiteStartHeld,
} from "./browserSwapsSlice";
import browserTakerReducer, {
  bitcoinQuickAmountSelected,
  bitcoinWalletStatusReceived,
  captchaChallengeReceived,
  captchaSetAside,
  engineLoadChanged,
  makerQuoteReceived,
  makerSubscribed,
  swapTutorialFinished,
  walletReady,
} from "./browserTakerSlice";
import { sendCommand } from "./engine";
import { EngineCommandError } from "./swapSetupErrors";
import { useEngine } from "./useEngine";

vi.mock("./store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));
vi.mock("./engine", () => ({
  sendCommand: vi.fn(),
  cancelSwap: vi.fn(async () => {}),
  resumeSwap: vi.fn(async () => {}),
  requestAutoResume: vi.fn(),
  requestSwapDrivers: vi.fn(),
  refreshResumableSwaps: vi.fn(),
  requestBitcoinLockEstimate: vi.fn(),
  subscribeExtensionReviews: () => () => {},
  extensionReviewsSnapshot: () => 0,
  subscribeMakerConnection: () => () => {},
}));
vi.mock("./extensionTransport", () => ({
  usesExtension: true,
  openExtensionWallet: vi.fn(),
  subscribeExtensionOpenFailure: () => () => {},
}));

vi.mock("./SwapTutorial.tsx", () => ({ default: () => null }));

const MAKER =
  "/dns4/maker.test/tcp/443/wss/p2p/12D3KooWDtaNYVx22f9ZdqxMMDV9G2irvXocLpcnGTN4y84uQDSP";
const PEER = MAKER.split("/p2p/")[1];
const estimate = {
  query_id: "test",
  purpose: BitcoinLockEstimatePurpose.Entered,
  entered_sats: 810_000,
  lock_sats: 809_000,
  fee_sats: 1_000,
};

function shop() {
  const store = configureStore({
    reducer: {
      browserTaker: browserTakerReducer,
      browserSwaps: browserSwapsReducer,
      rpc: rpcReducer,
      rates: ratesReducer,
      settings: settingsReducer,
      p2p: p2pReducer,
    },
  });
  store.dispatch(engineLoadChanged({ phase: "ready" } as never));
  store.dispatch(
    walletReady({
      fingerprint: "wallet",
      network: "testnet",
      address: "tb1qwallet",
      peer_id: PEER,
    } as never),
  );
  store.dispatch(
    bitcoinWalletStatusReceived({
      confirmed_sats: 2_000_000,
      pending_sats: 0,
      max_giveable_sats: 1_900_000,
      max_giveable_fee_sats: 1_000,
      address: "tb1qwallet",
      chain_height: 100,
    } as never),
  );
  store.dispatch(makerSubscribed({ maker: MAKER, peer_id: PEER }));
  store.dispatch(
    makerQuoteReceived({
      peer_id: PEER,
      quote: {
        price: 7_822_030,
        min_quantity: 800_000,
        max_quantity: 1_500_000,
      },
    } as never),
  );
  store.dispatch(swapTutorialFinished());
  store.dispatch(
    bitcoinQuickAmountSelected({ input: "0.0081", estimate } as never),
  );
  return store;
}

function Page() {
  return <SwapPage engine={useEngine()} />;
}

async function page(store: ReturnType<typeof shop>, ui: ReactNode) {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const show = (view: ReactNode) =>
    act(async () =>
      root.render(
        <Provider store={store}>
          <SnackbarProvider>{view}</SnackbarProvider>
        </Provider>,
      ),
    );
  await show(ui);
  return {
    element,
    show,
    stop: async () => {
      await act(async () => root.unmount());
      element.remove();
    },
  };
}

const startButton = (element: HTMLElement) =>
  element.querySelector<HTMLButtonElement>('[data-testid="swap-start"]');
const heldButton = (element: HTMLElement) =>
  element.querySelector<HTMLButtonElement>(
    '[data-testid="swap-open-approval"]',
  );

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("VITE_MAKER_ADDRESS", MAKER);
  vi.stubEnv("VITE_SITE_URL", "https://demo-mainnet.eigenwallet.org/");
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.mocked(sendCommand).mockReset();
  vi.mocked(sendCommand).mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("keeps a held start through a page change and shows how it ended", async () => {
  let refuse!: (reason: Error) => void;
  vi.mocked(sendCommand).mockImplementation((command) =>
    command.cmd === "start_swap"
      ? new Promise((_, reject) => {
          refuse = reject;
        })
      : Promise.resolve(),
  );
  const store = shop();
  const view = await page(store, <Page />);
  try {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve));
    });
    const start = startButton(view.element)!;
    expect(start.textContent).toBe("Continue in extension");
    await act(async () => start.click());

    expect(sendCommand).toHaveBeenCalledWith({
      cmd: "start_swap",
      args: { maker: expect.any(Array), btc_sats: 809_000 },
    });
    expect(heldButton(view.element)?.textContent).toBe("Finish in extension");

    await view.show(null);
    await view.show(<Page />);
    expect(heldButton(view.element)?.textContent).toBe("Finish in extension");
    expect(startButton(view.element)).toBeNull();

    await act(async () => {
      store.dispatch(
        swapDriversReceived([
          {
            swap_id: "resumed",
            kind: SwapDriverKind.Resume,
            phase: SwapDriverPhase.Running,
          },
        ]),
      );
    });
    expect(heldButton(view.element)).not.toBeNull();

    await view.show(null);
    await act(async () =>
      refuse(new EngineCommandError("You closed the swap.", null)),
    );
    expect(store.getState().browserSwaps.websiteStart).toEqual({
      held: false,
      error: null,
    });

    await view.show(<Page />);
    expect(document.body.textContent).not.toContain("You closed the swap.");
    expect(
      document.body.querySelector('[data-testid="swap-setup-failure-dialog"]'),
    ).toBeNull();
  } finally {
    await view.stop();
  }
});

it("keeps the wallet syncing for a held start on every page", async () => {
  const store = shop();
  function Sync() {
    return <WebsiteStartSync engine={useEngine()} />;
  }
  const view = await page(store, <Sync />);
  const syncs = () =>
    vi
      .mocked(sendCommand)
      .mock.calls.filter(([command]) => command.cmd === "sync_wallet");
  try {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    expect(syncs()).toHaveLength(0);

    await act(async () => {
      store.dispatch(websiteStartHeld(true));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    expect(syncs()).toHaveLength(1);
  } finally {
    await view.stop();
  }
});

it("opens a set-aside CAPTCHA from the swap form", async () => {
  const store = shop();
  store.dispatch(
    captchaChallengeReceived({
      request_id: "swap",
      site_key: "site-key",
      timeout_secs: 120,
      required: true,
      other_methods_running: false,
      received_at_ms: Date.now(),
    }),
  );
  store.dispatch(captchaSetAside({ request_id: "swap", starts: [] }));
  const view = await page(store, <Page />);
  try {
    const solve = view.element.querySelector<HTMLButtonElement>(
      '[data-testid="captcha-solve"]',
    )!;
    expect(solve.textContent).toBe("Solve CAPTCHA");
    expect(startButton(view.element)).toBeNull();

    await act(async () => solve.click());

    expect(store.getState().browserTaker.captchaAside).toBeNull();
  } finally {
    await view.stop();
  }
});
