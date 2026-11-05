// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { configureStore } from "@reduxjs/toolkit";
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
import browserTakerReducer, {
  engineDeathReceived,
  walletReady,
} from "./browserTakerSlice";
import browserSwapsReducer, {
  swapStartStepReceived,
} from "./browserSwapsSlice";
import BrowserTakerPage from "./BrowserTakerPage";
import { connectWalletUi } from "./walletUiClient";

const closeIdlePrompt = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("./promptWindow", () => ({ PROMPT_WINDOW: true, closeIdlePrompt }));
vi.mock("./store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));
vi.mock("./engine", () => ({
  sendCommand: vi.fn(async () => {}),
  cancelSwap: vi.fn(async () => {}),
  reloadEngine: vi.fn(async () => {}),
}));
vi.mock("./extensionTransport", () => ({
  usesExtension: false,
  openExtensionWallet: vi.fn(),
  subscribeExtensionOpenFailure: () => () => {},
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
  const initial = browserTakerReducer(undefined, { type: "init" });
  const store = configureStore({
    reducer: {
      browserTaker: browserTakerReducer,
      browserSwaps: browserSwapsReducer,
      rpc: rpcReducer,
      rates: ratesReducer,
      settings: settingsReducer,
      p2p: p2pReducer,
    },
    preloadedState: {
      browserTaker:
        load === "ready"
          ? { ...initial, load: { phase: "ready" as const } }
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
    swapStartStepReceived({
      flow_id: "offered-flow",
      step: {
        type: "Approve",
        content: { details, context: {}, expiration_ts },
      },
      answered: false,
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
    swapStartStepReceived({
      flow_id: "waiting-flow",
      step: { type: "Starting", content: { swap_id: "waiting-swap" } },
      answered: false,
    }),
  );
}

function loseBackgroundPage(store: Store) {
  const received = new Set<(message: object) => void>();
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
    extrasReceived: () => {},
    reload: () => {},
    startupFailure: async () => null,
  });
  for (const listener of received)
    listener({ type: "state", ack: 0, slices: {}, extras: null });
  for (const listener of disconnected) listener();
  expect(client.connectionLost()).toBe(true);
}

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

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("VITE_SITE_URL", "https://demo-mainnet.eigenwallet.org/");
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
    "the wait, when the engine dies",
    waitForOffer,
    "swap-start-waiting-swap",
    (store: Store) =>
      store.dispatch(engineDeathReceived({ reason: stopReason })),
    stopReason,
  ],
  [
    "the offer, when the background page is lost",
    offerSwap,
    "lock-bitcoin-receipt",
    loseBackgroundPage,
    "The extension's background page stopped.",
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

it("closes with nothing left to answer, unless the engine stopped", async () => {
  stubBrowser();
  const store = makeStore();
  await render(store);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000);
  });
  await act(async () => {
    store.dispatch(engineDeathReceived({ reason: stopReason }));
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(testId("prompt-engine-stopped")?.textContent).toContain(stopReason);
  expectClosedTimes(0);
});

it("asks the background page to close it when nothing is left to answer", async () => {
  stubBrowser();
  await render(makeStore());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_500);
  });
  expectClosedTimes(1);
});

it("does not ask to close while a step waits for an answer", async () => {
  stubBrowser();
  const store = makeStore();
  offerSwap(store);
  await render(store);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expectClosedTimes(0);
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
