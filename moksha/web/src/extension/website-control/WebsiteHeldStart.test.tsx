// @vitest-environment jsdom
import { configureStore } from "@reduxjs/toolkit";
import {
  BitcoinLockEstimatePurpose,
  ConnectionStatus,
  SwapDriverKind,
  SwapDriverPhase,
  SwapSetupErrorKind,
} from "gui-shared/models";
import {
  connectionChangeReceived,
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
import { SwapPage } from "@/features/swap/swapPageViews";
import { WebsiteStartSync } from "./WebsiteStartSync";
import {
  swapCardsSlice,
  swapStartErrorChanged,
  websiteStartHeld,
} from "@/state/swapCardsSlice";
import { swapsSlice } from "@/state/swapsSlice";
import engineQueriesReducer from "@/state/engineQueriesSlice";
import { engineSlice, engineLoadChanged } from "@/state/engineSlice";
import { websitesSlice } from "@/state/websitesSlice";
import {
  bitcoinLockSlice,
  bitcoinQuickAmountSelected,
} from "@/state/bitcoinLockSlice";
import { makerSlice } from "@/state/makerSlice";
import { captchaSetAside, captchaSlice } from "@/state/captchaSlice";
import { walletSlice } from "@/state/walletSlice";
import { widgetSlice } from "@/state/widgetSlice";
import { browserSettingsSlice } from "@/state/browserSettingsSlice";
import { openWallet } from "@/widgetTransport";
import { sendCommand } from "@/engine-client/engine";
import { EngineCommandError } from "@/protocol/swapSetupErrors";
import { useEngine } from "@/engine-client/useEngine";
import { engineEvent } from "@/protocol/engineEvent";
import { historySlice } from "@/state/historySlice";

vi.mock("@/state/store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));
vi.mock("@/engine-client/engine", () => ({
  sendCommand: vi.fn(),
  cancelSetup: vi.fn(async () => {}),
  cancelSwap: vi.fn(async () => {}),
  resumeSwap: vi.fn(async () => {}),
  requestAutoResume: vi.fn(),
  requestSwapDrivers: vi.fn(),
  refreshResumableSwaps: vi.fn(),
  requestBitcoinLockEstimate: vi.fn(),
  subscribeMakerConnection: () => () => {},
}));
vi.mock("@/extension/platform/extensionRole", async (original) => ({
  ...(await original<typeof import("@/extension/platform/extensionRole")>()),
  isWidget: true,
}));
vi.mock("@/widgetTransport", async (original) => ({
  ...(await original<typeof import("@/widgetTransport")>()),
  openWallet: vi.fn(),
}));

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

function shop(withQuote = true) {
  const store = configureStore({
    reducer: {
      engine: engineSlice.reducer,
      websites: websitesSlice.reducer,
      maker: makerSlice.reducer,
      captcha: captchaSlice.reducer,
      bitcoinLock: bitcoinLockSlice.reducer,
      history: historySlice.reducer,
      wallet: walletSlice.reducer,
      browserSettings: browserSettingsSlice.reducer,
      swaps: swapsSlice.reducer,
      swapCards: swapCardsSlice.reducer,
      engineQueries: engineQueriesReducer,
      rpc: rpcReducer,
      rates: ratesReducer,
      settings: settingsReducer,
      p2p: p2pReducer,
      widget: widgetSlice.reducer,
    },
    preloadedState: {
      widget: {
        wallet: "wallet",
        bitcoin: {
          revision: 1,
          max_giveable_sats: 1_900_000,
          max_giveable_fee_sats: 1_000,
        },
      },
    },
  });
  store.dispatch(engineLoadChanged({ phase: "ready" } as never));
  store.dispatch(
    engineEvent({
      channelName: "MakerSubscribed",
      event: { maker: MAKER, peer_id: PEER },
    }),
  );
  if (!withQuote) return store;
  store.dispatch(
    engineEvent({
      channelName: "MakerQuote",
      event: {
        peer_id: PEER,
        quote: {
          price: 7_822_030,
          min_quantity: 800_000,
          max_quantity: 1_500_000,
        },
      },
    } as never),
  );
  store.dispatch(
    bitcoinQuickAmountSelected({ input: "0.0081", estimate } as never),
  );
  return store;
}

function Page() {
  return <SwapPage engine={useEngine()} captchaSlot={() => {}} />;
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
  vi.stubGlobal("navigator", { ...navigator, userActivation: { isActive: true } });
  vi.stubEnv("VITE_MAKER_ADDRESS", MAKER);
  vi.stubEnv("VITE_SITE_URL", "https://atomic.orangefren.com/");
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
      args: { entered_sats: 810_000 },
    });
    expect(heldButton(view.element)?.textContent).toBe("Finish in extension");

    await view.show(null);
    await view.show(<Page />);
    expect(heldButton(view.element)?.textContent).toBe("Finish in extension");
    expect(startButton(view.element)).toBeNull();

    await act(async () => {
      store.dispatch(
        engineEvent({
          channelName: "SwapDrivers",
          event: [
            {
              swap_id: "resumed",
              run_id: "run",
              kind: SwapDriverKind.Resume,
              phase: SwapDriverPhase.Running,
            },
          ],
        }),
      );
    });
    expect(heldButton(view.element)).not.toBeNull();

    await view.show(null);
    await act(async () =>
      refuse(new EngineCommandError("You closed the swap.", null)),
    );
    expect(store.getState().swapCards.websiteStart).toEqual({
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

it.each([
  [SwapSetupErrorKind.SetupInterrupted, "Try again"],
  [SwapSetupErrorKind.ExtensionDisconnected, "Open extension"],
] as const)("handles %s without submitting another swap", async (kind, label) => {
  vi.mocked(openWallet).mockClear();
  vi.mocked(sendCommand).mockImplementation((command) =>
    command.cmd === "start_swap"
      ? Promise.reject(new EngineCommandError("Stopped", kind))
      : Promise.resolve(),
  );
  const view = await page(shop(), <Page />);
  try {
    await act(async () => startButton(view.element)!.click());
    const action = document.querySelector<HTMLButtonElement>(
      '[data-testid="swap-setup-failure-action"]',
    )!;
    expect(action.textContent).toBe(label);
    await act(async () => {
      action.click();
      await new Promise(requestAnimationFrame);
    });
    if (kind === SwapSetupErrorKind.SetupInterrupted) {
      expect(document.activeElement).toBe(startButton(view.element));
      expect(openWallet).not.toHaveBeenCalled();
    } else {
      expect(openWallet).toHaveBeenCalledOnce();
    }
    const starts = vi.mocked(sendCommand).mock.calls.filter(
      ([command]) => command.cmd === "start_swap",
    );
    expect(starts).toHaveLength(1);
  } finally {
    await view.stop();
  }
});

it("shows the text of a failed start under Details, closed at first", async () => {
  const text = "The operation failed. Open the extension's logs for details.";
  vi.mocked(sendCommand).mockImplementation((command) =>
    command.cmd === "start_swap"
      ? Promise.reject(new EngineCommandError(text, SwapSetupErrorKind.Other))
      : Promise.resolve(),
  );
  const view = await page(shop(), <Page />);
  try {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve));
    });
    await act(async () => startButton(view.element)!.click());

    const dialog = document.body.querySelector(
      '[data-testid="swap-setup-failure-dialog"]',
    )!;
    expect(dialog.textContent).toContain("The swap could not start");
    const details = dialog.querySelector<HTMLDetailsElement>(
      '[data-testid="swap-setup-failure-details"]',
    )!;
    expect(details.open).toBe(false);
    expect(details.textContent).toBe(`Details${text}`);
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

function setAsideCaptcha(store: ReturnType<typeof shop>) {
  store.dispatch(
    engineEvent({
      channelName: "CaptchaChallenge",
      event: {
        request_id: "swap",
        site_key: "site-key",
        maker_address: "/dns4/maker.test/tcp/443/wss/p2p/12D3KooWMaker",
        timeout_secs: 120,
        required: true,
        other_methods_running: false,
      },
    }),
  );
  store.dispatch(captchaSetAside({ request_id: "swap", starts: [] }));
}

it.each([
  "maker-subscription-error",
  "maker-disconnected",
  "captcha-solve",
])("returns focus to %s without activating it", async (target) => {
  const store = shop(target === "captcha-solve");
  if (target === "captcha-solve") {
    setAsideCaptcha(store);
  } else if (target === "maker-disconnected") {
    store.dispatch(
      connectionChangeReceived({
        peer_id: PEER,
        change: { type: "Connection", content: ConnectionStatus.Disconnected },
      }),
    );
  } else {
    const request = { maker: MAKER, request_id: "retry" };
    store.dispatch(makerSlice.actions.makerSubscriptionRequested(request));
    store.dispatch(
      makerSlice.actions.makerSubscriptionFailed({ ...request, error: "Offline" }),
    );
  }
  store.dispatch(
    swapStartErrorChanged({ kind: SwapSetupErrorKind.SetupInterrupted, details: null }),
  );
  const view = await page(store, <Page />);
  try {
    const before = store.getState();
    const panel = view.element.querySelector<HTMLElement>(
      `[data-testid="${target}"]`,
    )!;
    const button = panel.matches("button") ? panel : panel.querySelector("button");
    const retry = document.querySelector<HTMLButtonElement>(
      '[data-testid="swap-setup-failure-action"]',
    )!;
    expect(retry.textContent).toBe("Try again");
    await act(async () => {
      retry.click();
      await new Promise(requestAnimationFrame);
    });
    expect(document.activeElement).toBe(button);
    expect(store.getState().maker.makerSubscription).toBe(
      before.maker.makerSubscription,
    );
    expect(store.getState().captcha.captchaAside).toBe(before.captcha.captchaAside);
    expect(sendCommand).not.toHaveBeenCalled();
  } finally {
    await view.stop();
  }
});

it("opens a set-aside CAPTCHA from the swap form", async () => {
  const store = shop();
  setAsideCaptcha(store);
  const view = await page(store, <Page />);
  try {
    const solve = view.element.querySelector<HTMLButtonElement>(
      '[data-testid="captcha-solve"]',
    )!;
    expect(solve.textContent).toBe("Solve CAPTCHA");
    expect(startButton(view.element)).toBeNull();

    await act(async () => solve.click());

    expect(store.getState().captcha.captchaAside).toBeNull();
  } finally {
    await view.stop();
  }
});
