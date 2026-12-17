// @vitest-environment jsdom
import type { ExtensionMessage } from "@/shared/lib/extensionApi";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { combineReducers, configureStore } from "@reduxjs/toolkit";
import { withCardRules } from "@/shared/test/testSupport";
import { Provider } from "react-redux";
import { SnackbarProvider } from "notistack";
import {
  approvalEventReceived,
  ratesReducer,
  settingsReducer,
  p2pReducer,
  rpcReducer,
} from "gui-shared/store";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { engineSlice, engineDeathReceived } from "@/state/engineSlice";
import { websiteStartChanged, websitesSlice } from "@/state/websitesSlice";
import { makerSlice } from "@/state/makerSlice";
import { devAlertsSlice } from "@/state/devAlertsSlice";
import { captchaSlice } from "@/state/captchaSlice";
import {
  bitcoinLockEstimateRequested,
  bitcoinLockSlice,
} from "@/state/bitcoinLockSlice";
import { engineEvent } from "@/protocol/engineEvent";
import { walletReady, walletSlice } from "@/state/walletSlice";
import { widgetSlice } from "@/state/widgetSlice";
import { swapCardsSlice } from "@/state/swapCardsSlice";
import { swapsSlice } from "@/state/swapsSlice";
import {
  BitcoinLockEstimatePurpose,
  SwapDriverKind,
  SwapSetupErrorKind,
} from "gui-shared/models";
import { SWAP_SETUP_ERROR_COPY } from "@/protocol/swapSetupErrors";
import BrowserTakerPage from "@/app/BrowserTakerPage";
import { connectWalletUi } from "@/extension/wallet-ui/walletUiClient";
import type { WebsiteStartStep } from "@/protocol/websiteRequests";
import { browserSettingsSlice } from "@/state/browserSettingsSlice";

const closeIdlePrompt = vi.hoisted(() => vi.fn(async () => ({})));
const reportShownSteps = vi.hoisted(() =>
  vi.fn(async (_ids: string[]) => ({})),
);
vi.mock("./promptWindow", () => ({
  PROMPT_WINDOW: true,
  closeIdlePrompt,
  reportShownSteps,
}));
vi.mock("@/state/store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));
vi.mock("@/engine-client/engine", () => ({
  sendCommand: vi.fn(async () => {}),
  cancelSwap: vi.fn(async () => {}),
  reloadEngine: vi.fn(async () => {}),
}));
const wallet = "moz-extension://wallet/index.html";
const stopReason = "RuntimeError: unreachable";

function stubBrowser() {
  const browser = {
    runtime: { getURL: (path: string) => `moz-extension://wallet/${path}` },
    tabs: {
      query: vi.fn(async (): Promise<{ id: number; windowId: number }[]> => []),
      create: vi.fn(async () => ({ id: 8, windowId: 2 })),
      update: vi.fn(async () => ({})),
    },
    windows: { update: vi.fn(async () => ({})) },
  };
  vi.stubGlobal("browser", browser);
  return browser;
}

function makeStore(load: "ready" | "loading" = "ready") {
  const initial = engineSlice.reducer(undefined, { type: "init" });
  const store = configureStore({
    reducer: withCardRules(
      combineReducers({
        engine: engineSlice.reducer,
        websites: websitesSlice.reducer,
        maker: makerSlice.reducer,
        devAlerts: devAlertsSlice.reducer,
        captcha: captchaSlice.reducer,
        bitcoinLock: bitcoinLockSlice.reducer,
        wallet: walletSlice.reducer,
        widget: widgetSlice.reducer,
        browserSettings: browserSettingsSlice.reducer,
        swaps: swapsSlice.reducer,
        swapCards: swapCardsSlice.reducer,
        rpc: rpcReducer,
        rates: ratesReducer,
        settings: settingsReducer,
        p2p: p2pReducer,
      }),
    ),
    preloadedState: {
      engine:
        load === "ready"
          ? { ...initial, lifecycle: { phase: "ready" as const } }
          : initial,
    },
  });
  if (load === "ready")
    store.dispatch(
      walletReady({
        fingerprint: "preview",
        address: "test",
        network: "testnet",
        peer_id: "test",
      }),
    );
  return store;
}

type Store = ReturnType<typeof makeStore>;

function offerSwap(store: Store) {
  const details = {
    btc_lock_amount: 100_000,
    btc_network_fee: 1_000,
    xmr_receive_amount: 2_000_000_000_000,
    monero_receive_pool: [
      { address: "monero-address", percentage: 1, label: "Main" },
    ],
    swap_id: "offered-swap",
    btc_amnesty_amount: 0,
    has_full_refund_signature: true,
    cancel_timelock: 20,
    punish_timelock: 40,
  };
  const expiration_ts = Math.floor(Date.now() / 1000) + 60;
  store.dispatch(
    engineEvent({
      channelName: "SwapStart",
      event: {
        flow_id: "offered-flow",
        step: {
          type: "Approve",
          content: { details, context: {}, expiration_ts },
        },
        answered: false,
      },
    }),
  );
  store.dispatch(
    approvalEventReceived({
      request_id: "offer",
      request: { type: "LockBitcoin", content: details },
      request_status: { state: "Pending", content: { expiration_ts } },
    }),
  );
}

function waitForOffer(store: Store) {
  store.dispatch(
    engineEvent({
      channelName: "SwapStart",
      event: {
        flow_id: "waiting-flow",
        step: { type: "Starting", content: { swap_id: "waiting-swap" } },
        answered: false,
      },
    }),
  );
}

function loseBackgroundPage(store: Store) {
  const received = new Set<(message: ExtensionMessage) => void>();
  const disconnected = new Set<() => void>();
  const client = connectWalletUi({
    runtime: {
      connect: () => ({
        name: "wallet-ui",
        postMessage: () => {},
        disconnect: () => {},
        onMessage: { addListener: (listener) => received.add(listener) },
        onDisconnect: { addListener: (listener) => disconnected.add(listener) },
      }),
    },
    dispatch: store.dispatch,
    reload: () => {},
    startupFailure: async () => null,
  });
  for (const listener of received)
    listener({ type: "state", ack: 0, slices: {} });
  for (const listener of disconnected) listener();
  expect(client.connectionLost()).toBe(true);
}

function holdWebsiteStart(store: Store, step: WebsiteStartStep | null) {
  store.dispatch(
    websiteStartChanged(
      step === null
        ? null
        : {
            id: "held-start",
            origin: "https://site.example",
            privateWindow: false,
            maker: { label: "Site maker", peerId: "12D3KooWSiteMaker" },
            enteredSats: 100_000,
            step,
          },
    ),
  );
}

const currentStep = (frame: Element | null) =>
  frame?.querySelector('[aria-current="step"]')?.textContent;

const roots: (() => void)[] = [];
async function render(store: Store) {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  await act(async () =>
    root.render(
      <Provider store={store}>
        <SnackbarProvider>
          <BrowserTakerPage />
        </SnackbarProvider>
      </Provider>,
    ),
  );
  roots.push(() => {
    root.unmount();
    element.remove();
  });
  return element;
}

const testId = (id: string) => document.querySelector(`[data-testid="${id}"]`);

function expectFrameShowsOnlyTheStep(kind: SwapSetupErrorKind) {
  const frame = testId("swap-setup-stopped-offered-swap");
  expect(frame).not.toBeNull();
  expect(frame?.textContent).toContain("Swap offer");
  expect(frame?.textContent).not.toContain(SWAP_SETUP_ERROR_COPY[kind].title);
  expect(frame?.textContent).not.toContain(SWAP_SETUP_ERROR_COPY[kind].body);
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("VITE_SITE_URL", "https://atomic.orangefren.com/");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.spyOn(window, "close").mockImplementation(() => {});
});

const expectClosedTimes = (times: number) => {
  expect(window.close).not.toHaveBeenCalled();
  expect(closeIdlePrompt).toHaveBeenCalledTimes(times);
};

afterEach(async () => {
  await act(async () => {
    for (const unmount of roots.splice(0)) unmount();
  });
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it.each([
  [
    "the offer, when the engine dies",
    offerSwap,
    "lock-bitcoin-receipt",
    (store: Store) =>
      store.dispatch(engineDeathReceived({ reason: stopReason })),
    stopReason,
  ],
  [
    "the wait, when the background page is lost",
    waitForOffer,
    "swap-start-waiting-swap",
    loseBackgroundPage,
    "The extension's background page stopped.",
  ],
])("replaces %s", async (_name, step, stepId, stop, reason) => {
  const browser = stubBrowser();
  const store = makeStore();
  step(store);
  await render(store);
  expect(testId(stepId)).not.toBeNull();

  await act(async () => {
    stop(store);
  });

  const stopped = testId("prompt-engine-stopped");
  expect(stopped?.textContent).toContain("The engine stopped");
  expect(stopped?.textContent).toContain(reason);
  expect(testId(stepId)).toBeNull();
  expect(document.body.textContent).not.toContain("Offer ends in");
  expect(testId("swap-cancel-waiting-swap")).toBeNull();

  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expectClosedTimes(0);

  await act(async () => {
    (testId("prompt-open-wallet") as HTMLElement).click();
  });
  expect(browser.tabs.query).toHaveBeenCalledWith({ url: wallet });
  expect(browser.tabs.create).toHaveBeenCalledWith({
    url: wallet,
    active: true,
  });
  expect(browser.windows.update).toHaveBeenCalledWith(2, { focused: true });
  expect(testId("prompt-engine-stopped")).not.toBeNull();
  expectClosedTimes(0);
});

it.each([
  ["nothing is left to answer", (_store: Store) => {}, false, 1],
  ["a step waits for an answer", offerSwap, false, 0],
  ["the engine stopped", (_store: Store) => {}, true, 0],
] as const)(
  "asks the background page to close it only when %s",
  async (_name, step, dies, closes) => {
    stubBrowser();
    const store = makeStore();
    step(store);
    await render(store);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    if (dies)
      await act(async () => {
        store.dispatch(engineDeathReceived({ reason: stopReason }));
      });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    if (dies)
      expect(testId("prompt-engine-stopped")?.textContent).toContain(
        stopReason,
      );
    expectClosedTimes(closes);
  },
);

it("fills the popup window without the wallet tab's window frame", async () => {
  stubBrowser();
  const store = makeStore();
  offerSwap(store);
  await render(store);
  expect(testId("prompt-window")).not.toBeNull();
  expect(testId("lock-bitcoin-receipt")).not.toBeNull();
  expect(testId("app-desk")).toBeNull();
  expect(testId("browser-app")).toBeNull();
});

it("reports each step once, after it is on the screen", async () => {
  stubBrowser();
  const store = makeStore();
  await render(store);
  expect(reportShownSteps).not.toHaveBeenCalled();

  await act(async () => {
    waitForOffer(store);
  });
  expect(testId("swap-start-waiting-swap")).not.toBeNull();
  expect(reportShownSteps.mock.calls).toEqual([[["waiting-swap"]]]);

  await act(async () => {
    store.dispatch(
      engineEvent({
        channelName: "SwapStart",
        event: {
          flow_id: "second-flow",
          step: { type: "Starting", content: { swap_id: "second-swap" } },
          answered: false,
        },
      }),
    );
  });
  expect(reportShownSteps.mock.calls).toEqual([
    [["waiting-swap"]],
    [["second-swap"]],
  ]);

  await act(async () => {
    store.dispatch(engineDeathReceived({ reason: stopReason }));
  });
  expect(reportShownSteps).toHaveBeenCalledTimes(2);
});

it("shows a background page that failed before the first state", async () => {
  stubBrowser();
  const store = makeStore("loading");
  await render(store);
  await act(async () => {
    store.dispatch(engineDeathReceived({ reason: stopReason }));
  });
  expect(testId("prompt-engine-stopped")?.textContent).toContain(stopReason);
  expect(testId("engine-load")).toBeNull();
});

it("shows a failed open and keeps the reason on screen", async () => {
  const browser = stubBrowser();
  browser.tabs.query.mockRejectedValue(new Error("no browser window"));
  const store = makeStore();
  waitForOffer(store);
  await render(store);
  await act(async () => {
    store.dispatch(engineDeathReceived({ reason: stopReason }));
  });
  await act(async () => {
    (testId("prompt-open-wallet") as HTMLElement).click();
  });
  const stopped = testId("prompt-engine-stopped");
  expect(stopped?.textContent).toContain("no browser window");
  expect(stopped?.textContent).toContain(stopReason);
});

it("explains an expired offer and stays open until the person closes it", async () => {
  stubBrowser();
  const store = makeStore();
  offerSwap(store);
  await render(store);
  expect(testId("lock-bitcoin-receipt")).not.toBeNull();

  await act(async () => {
    store.dispatch(
      engineEvent({
        channelName: "SwapDriverTransition",
        event: {
          swap_id: "offered-swap",
          kind: SwapDriverKind.Start,
          flow_id: "offered-flow",
          transition: {
            type: "StoppedBeforeLock",
            content: { kind: SwapSetupErrorKind.OfferExpired },
          },
        },
      }),
    );
  });
  expect(testId("swap-setup-failure-dialog")?.textContent).toContain(
    "The offer ran out of time",
  );
  expectFrameShowsOnlyTheStep(SwapSetupErrorKind.OfferExpired);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expectClosedTimes(0);

  await act(async () => {
    (testId("swap-setup-failure-action") as HTMLElement).click();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_500);
  });
  expect(testId("swap-setup-failure-dialog")).toBeNull();
  expect(testId("swap-setup-stopped-offered-swap")).toBeNull();
  expectClosedTimes(1);
});

async function acceptOffer(store: Store) {
  offerSwap(store);
  await render(store);
  await act(async () => {
    store.dispatch(
      engineEvent({
        channelName: "SwapStart",
        event: {
          flow_id: "offered-flow",
          step: { type: "Run", content: { swap_id: "offered-swap" } },
          answered: false,
        },
      }),
    );
    store.dispatch(
      engineEvent({
        channelName: "SwapProgress",
        event: {
          swap_id: "offered-swap",
          event: { type: "RetrievingMoneroBlockheight" },
        },
      }),
    );
  });
}

it("stays open after an accepted offer until the lock is published", async () => {
  stubBrowser();
  const store = makeStore();
  await acceptOffer(store);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expectClosedTimes(0);

  await act(async () => {
    store.dispatch(
      engineEvent({
        channelName: "SwapProgress",
        event: {
          swap_id: "offered-swap",
          event: { type: "BtcLockPublishInflight" },
        },
      }),
    );
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_500);
  });
  expectClosedTimes(1);
});

it("says that it waits for the maker, until the setup error replaces it", async () => {
  stubBrowser();
  const store = makeStore();
  await acceptOffer(store);
  expect(testId("prompt-window-status")?.textContent).toBe(
    "Waiting for the maker to confirm the swap...",
  );

  await act(async () => {
    store.dispatch(
      engineEvent({
        channelName: "SwapDriverTransition",
        event: {
          swap_id: "offered-swap",
          kind: SwapDriverKind.Start,
          flow_id: "offered-flow",
          transition: {
            type: "StoppedBeforeLock",
            content: { kind: SwapSetupErrorKind.SetupInterrupted },
          },
        },
      }),
    );
  });
  expect(testId("prompt-window-status")).toBeNull();
  expect(testId("swap-setup-failure-dialog")?.textContent).toContain(
    "The setup was interrupted",
  );
  expectFrameShowsOnlyTheStep(SwapSetupErrorKind.SetupInterrupted);

  await act(async () => {
    (testId("swap-setup-failure-action") as HTMLElement).click();
  });
  expect(testId("swap-setup-stopped-offered-swap")).toBeNull();
});

it("offers Solve CAPTCHA when a swap start waits and opens the dialog on click", async () => {
  stubBrowser();
  const store = makeStore();
  holdWebsiteStart(store, "deposit");
  await render(store);

  await act(async () => {
    store.dispatch(
      engineEvent({
        channelName: "CaptchaChallenge",
        event: {
          request_id: "background",
          site_key: "site-key",
          timeout_secs: 120,
          required: false,
          other_methods_running: false,
        },
      }),
    );
  });
  expect(testId("captcha-reopen")).toBeNull();
  expect(testId("maker-captcha-modal")).toBeNull();

  await act(async () => waitForOffer(store));
  expect(testId("captcha-reopen")).not.toBeNull();
  expect(testId("maker-captcha-modal")).toBeNull();

  await act(async () => {
    (testId("captcha-reopen") as HTMLElement).click();
  });
  expect(testId("maker-captcha-modal")).not.toBeNull();
});

it("asks for what the maker's minimum still needs when the balance covers the total", async () => {
  stubBrowser();
  const store = makeStore();
  holdWebsiteStart(store, "deposit");
  store.dispatch(
    engineEvent({
      channelName: "BitcoinWalletStatus",
      event: {
        confirmed_sats: 100_000,
        pending_sats: 0,
        max_giveable_sats: 900,
        max_giveable_fee_sats: 99_100,
        address: "tb1qwallet",
        chain_height: 100,
      },
    }),
  );
  store.dispatch(
    engineEvent({
      channelName: "MakerQuote",
      event: {
        peer_id: "12D3KooWSiteMaker",
        quote: {
          price: 1,
          min_quantity: 1_000,
          max_quantity: 1_000_000,
          refund_policy: { type: "FullRefund" },
        },
      },
    }),
  );
  store.dispatch(
    bitcoinLockEstimateRequested({
      purpose: BitcoinLockEstimatePurpose.Entered,
      request_id: "total",
    }),
  );
  store.dispatch(
    engineEvent({
      channelName: "BitcoinLockAmountEstimate",
      event: {
        query_id: "total",
        purpose: BitcoinLockEstimatePurpose.Entered,
        entered_sats: 100_000,
        lock_sats: 99_000,
        fee_sats: 1_000,
      },
    }),
  );
  await render(store);

  expect(testId("swap-deposit-amount")?.textContent).toBe("0.000011 BTC");
  expect(testId("swap-deposit-missing")?.textContent).toContain("0.000011 BTC");
});

it("focuses a wallet tab that is already open", async () => {
  const browser = stubBrowser();
  browser.tabs.query.mockResolvedValue([{ id: 7, windowId: 3 }]);
  const store = makeStore();
  waitForOffer(store);
  await render(store);
  await act(async () => {
    store.dispatch(engineDeathReceived({ reason: stopReason }));
  });
  await act(async () => {
    (testId("prompt-open-wallet") as HTMLElement).click();
  });
  expect(browser.tabs.create).not.toHaveBeenCalled();
  expect(browser.tabs.update).toHaveBeenCalledWith(7, { active: true });
  expect(browser.windows.update).toHaveBeenCalledWith(3, { focused: true });
});

it.each([
  ["deposit" as const, "Deposit"],
  ["details" as const, "Addresses"],
])("keeps the %s step when the engine stops", async (step, name) => {
  stubBrowser();
  const store = makeStore();
  await render(store);
  await act(async () => {
    holdWebsiteStart(store, step);
  });
  await act(async () => {
    holdWebsiteStart(store, null);
    store.dispatch(engineDeathReceived({ reason: stopReason }));
  });
  const stopped = testId("prompt-engine-stopped");
  expect(stopped?.textContent).toContain(stopReason);
  expect(currentStep(stopped)).toBe(name);
});

it.each([
  ["before the swap's own first step", (_store: Store) => {}],
  ["while the swap shows its first step", waitForOffer],
])("keeps the offer step when the engine stops %s", async (_name, flow) => {
  stubBrowser();
  const store = makeStore();
  await render(store);
  await act(async () => {
    holdWebsiteStart(store, "starting");
    flow(store);
  });
  expect(currentStep(testId("prompt-window"))).toBe("Offer");
  await act(async () => {
    holdWebsiteStart(store, null);
    store.dispatch(engineDeathReceived({ reason: stopReason }));
  });
  expect(currentStep(testId("prompt-engine-stopped"))).toBe("Offer");
});
