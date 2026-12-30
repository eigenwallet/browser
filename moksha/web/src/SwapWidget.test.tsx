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
import { act } from "react";
import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SwapWidget } from "@/SwapWidget";
import { engineSlice } from "@/state/engineSlice";
import { makerSlice } from "@/state/makerSlice";
import { captchaSlice } from "@/state/captchaSlice";
import { walletSlice } from "@/state/walletSlice";
import { widgetSlice, type WidgetState } from "@/state/widgetSlice";
import { historySlice } from "@/state/historySlice";
import { swapsSlice } from "@/state/swapsSlice";
import { swapCardsSlice } from "@/state/swapCardsSlice";
import { websitesSlice } from "@/state/websitesSlice";
import { browserSettingsSlice } from "@/state/browserSettingsSlice";
import {
  bitcoinLockSlice,
  bitcoinQuickAmountSelected,
} from "@/state/bitcoinLockSlice";
import { walletSyncSlice } from "@/state/walletSyncSlice";
import { engineResourcesSlice } from "@/features/diagnostics/engineResourcesSlice";
import engineQueriesReducer from "@/state/engineQueriesSlice";
import { engineEvent } from "@/protocol/engineEvent";
import {
  refreshResumableSwaps,
  resumeSwap,
  sendCommand,
} from "@/engine-client/engine";
import { openWallet, openWidgetSwap, verifyWidget } from "@/widgetTransport";

vi.mock("@/state/store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));
vi.mock("@/engine-client/engine", () => ({
  sendCommand: vi.fn(async () => {}),
  cancelSetup: vi.fn(async () => {}),
  cancelSwap: vi.fn(async () => {}),
  resumeSwap: vi.fn(async () => {}),
  requestAutoResume: vi.fn(),
  requestSwapDrivers: vi.fn(),
  refreshResumableSwaps: vi.fn(),
  requestBitcoinLockEstimate: vi.fn(),
}));
vi.mock("@/extension/platform/extensionRole", async (original) => ({
  ...(await original<typeof import("@/extension/platform/extensionRole")>()),
  isWidget: true,
}));
const connection = vi.hoisted(() => ({
  current: { state: "connected" } as
    { state: "connected" } | { state: "closed"; detail: string },
}));
const verifying = vi.hoisted(() => ({
  active: false,
  listeners: new Set<() => void>(),
}));
const setVerifying = (active: boolean) => {
  verifying.active = active;
  for (const listener of verifying.listeners) listener();
};
vi.mock("@/widgetTransport", () => ({
  cancelWidgetSetup: vi.fn(),
  openWallet: vi.fn(),
  openWidgetSwap: vi.fn(),
  reportWidgetHeight: vi.fn(),
  subscribeWidgetConnection: () => () => {},
  verifyWidget: vi.fn(),
  widgetConnectionSnapshot: () => connection.current,
  subscribeWidgetVerifying: (listener: () => void) => {
    verifying.listeners.add(listener);
    return () => verifying.listeners.delete(listener);
  },
  widgetVerifyingSnapshot: () => verifying.active,
  widgetSite: () => ({ captchaUrl: "https://site.test/captcha.html" }),
}));
const MAKER =
  "/dns4/maker.test/tcp/443/wss/p2p/12D3KooWDtaNYVx22f9ZdqxMMDV9G2irvXocLpcnGTN4y84uQDSP";
const PEER = MAKER.split("/p2p/")[1];

const OPEN_WALLET: WidgetState = {
  wallet: "wallet-token",
  bitcoin: {
    revision: 1,
    max_giveable_sats: 1_900_000,
    max_giveable_fee_sats: 1_000,
  },
};

function makeStore(
  widget: WidgetState = { wallet: null, bitcoin: null },
  captcha: Partial<ReturnType<typeof captchaSlice.getInitialState>> = {},
) {
  const initial = engineSlice.reducer(undefined, { type: "init" });

  return configureStore({
    reducer: {
      engine: engineSlice.reducer,
      maker: makerSlice.reducer,
      captcha: captchaSlice.reducer,
      wallet: walletSlice.reducer,
      history: historySlice.reducer,
      swaps: swapsSlice.reducer,
      swapCards: swapCardsSlice.reducer,
      websites: websitesSlice.reducer,
      browserSettings: browserSettingsSlice.reducer,
      bitcoinLock: bitcoinLockSlice.reducer,
      walletSync: walletSyncSlice.reducer,
      engineResources: engineResourcesSlice.reducer,
      engineQueries: engineQueriesReducer,
      rpc: rpcReducer,
      rates: ratesReducer,
      settings: settingsReducer,
      p2p: p2pReducer,
      widget: widgetSlice.reducer,
    },
    preloadedState: {
      engine: { ...initial, lifecycle: { phase: "ready" as const } },
      captcha: { ...captchaSlice.getInitialState(), ...captcha },
      widget,
    },
  });
}

function readyToStart(store: ReturnType<typeof makeStore>) {
  store.dispatch(
    engineEvent({
      channelName: "MakerSubscribed",
      event: { maker: MAKER, peer_id: PEER },
    } as never),
  );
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
    bitcoinQuickAmountSelected({
      input: "0.0081",
      estimate: {
        query_id: "test",
        purpose: BitcoinLockEstimatePurpose.Entered,
        entered_sats: 810_000,
        lock_sats: 809_000,
        fee_sats: 1_000,
      },
    } as never),
  );
}

let unmount = () => {};
async function render(store: ReturnType<typeof makeStore>) {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  await act(async () =>
    root.render(
      <Provider store={store}>
        <SnackbarProvider>
          <SwapWidget />
        </SnackbarProvider>
      </Provider>,
    ),
  );
  unmount = () => {
    root.unmount();
    element.remove();
  };
}

const find = <T extends HTMLElement = HTMLElement>(testId: string) =>
  document.querySelector<T>(`[data-testid="${testId}"]`);
const press = (isActive: boolean) =>
  vi.stubGlobal("navigator", { ...navigator, userActivation: { isActive } });
const starts = () =>
  vi
    .mocked(sendCommand)
    .mock.calls.map(([command]) => command)
    .filter((command) => command.cmd === "start_swap");

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubEnv("VITE_MAKER_ADDRESS", MAKER);
  vi.stubEnv("VITE_SITE_URL", "https://atomic.orangefren.com/");
  HTMLElement.prototype.scrollIntoView = vi.fn();
  connection.current = { state: "connected" };
  verifying.active = false;
});

afterEach(async () => {
  await act(async () => unmount());
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("says that the wallet is gone, with no button into a closed connection", async () => {
  connection.current = { state: "closed", detail: "Reload this page." };
  await render(makeStore());
  expect(find("widget-notice")?.textContent).toContain("Reload this page.");
  expect(find("widget-open-wallet")).toBeNull();
  expect(find("swap-start")).toBeNull();
});

it("marks the widget while its verification popup is open, without taking clicks", async () => {
  await render(makeStore(OPEN_WALLET));
  expect(find("widget-verify-scan")).toBeNull();

  await act(async () => setVerifying(true));
  const scan = find("widget-verify-scan")!;
  expect(find("swap-widget")!.contains(scan)).toBe(true);
  expect(getComputedStyle(scan).pointerEvents).toBe("none");
  expect(getComputedStyle(scan).position).toBe("absolute");

  await act(async () => setVerifying(false));
  expect(find("widget-verify-scan")).toBeNull();
});

it("does not move the verification scan", async () => {
  await render(makeStore(OPEN_WALLET));
  await act(async () => setVerifying(true));
  const scan = find("widget-verify-scan")!;
  const classes = new Set(
    [scan, ...scan.querySelectorAll("*")].flatMap((element) =>
      [...element.classList].map((name) => `.${name}`),
    ),
  );
  const holdsRules = (rule: CSSRule): rule is CSSGroupingRule =>
    "cssRules" in rule;
  const flatten = (rules: CSSRule[]): CSSRule[] =>
    rules.flatMap((rule) =>
      holdsRules(rule) ? [rule, ...flatten([...rule.cssRules])] : [rule],
    );
  const own = flatten(
    [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]),
  ).filter(
    (rule): rule is CSSStyleRule =>
      rule instanceof CSSStyleRule && classes.has(rule.selectorText),
  );
  expect(own.length).toBeGreaterThan(0);
  const moves = own
    .flatMap((rule) => [
      rule.style.getPropertyValue("animation"),
      rule.style.getPropertyValue("animation-name"),
    ])
    .filter((animation) => !!animation && animation !== "none");
  expect(moves).toEqual([]);
});

it("leads to the wallet when there is none yet", async () => {
  await render(makeStore());
  expect(find("widget-notice")?.textContent).toContain("Wallet required");
  expect(find("swap-widget")!.querySelector("[inert]")).not.toBeNull();
  expect(find("swap-start")).toBeNull();
  await act(async () => find("widget-verify")!.click());
  expect(verifyWidget).toHaveBeenCalledOnce();
  await act(async () => find("widget-open-wallet")!.click());
  expect(openWallet).toHaveBeenCalledOnce();
  expect(sendCommand).not.toHaveBeenCalled();
});

it("starts a swap by its amount only, and only on a press of the person", async () => {
  const store = makeStore(OPEN_WALLET);
  readyToStart(store);
  await render(store);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve));
  });

  press(false);
  await act(async () => find("swap-start")!.click());
  expect(starts()).toEqual([]);

  press(true);
  await act(async () => find("swap-start")!.click());
  expect(starts()).toEqual([
    { cmd: "start_swap", args: { entered_sats: 810_000 } },
  ]);
});

const RUNNING_SWAP = "swapA";
const RETRYING_SWAP = "swapB";
const SAVED_SWAP = "swapC";

const SAVED = {
  type: "Ready",
  content: {
    swap_id: SAVED_SWAP,
    btc_amount: 100_000,
    xmr_amount: 2_000_000_000_000,
    btc_lock_fee: 1_000,
    cancel_timelock: 20,
    punish_timelock: 40,
    state_name: "btc is locked",
    updated_at: "2026-10-24 09:00:00 UTC",
    warnings: [],
  },
};

function expectNoResume() {
  expect(resumeSwap).not.toHaveBeenCalled();
  expect(refreshResumableSwaps).not.toHaveBeenCalled();
  const commands = vi.mocked(sendCommand).mock.calls.map(([command]) => command.cmd);
  expect(commands).not.toContain("resume_swap");
  expect(commands).not.toContain("wake_retry");
  expect(commands).not.toContain("list_resumable_swaps");
}

it("shows the swap form and no running, retrying or saved swap", async () => {
  const store = makeStore(OPEN_WALLET);
  readyToStart(store);
  store.dispatch(
    engineEvent({
      channelName: "ResumableSwaps",
      event: [RUNNING_SWAP, RETRYING_SWAP, SAVED_SWAP].map((swap_id) => ({
        ...SAVED,
        content: { ...SAVED.content, swap_id },
      })),
    } as never),
  );
  store.dispatch(
    engineEvent({
      channelName: "SwapDrivers",
      event: [
        {
          swap_id: RUNNING_SWAP,
          kind: SwapDriverKind.Resume,
          phase: SwapDriverPhase.Running,
        },
        {
          swap_id: RETRYING_SWAP,
          kind: SwapDriverKind.Resume,
          phase: SwapDriverPhase.WaitingRetry,
        },
      ],
    } as never),
  );
  store.dispatch(
    engineEvent({
      channelName: "SwapProgress",
      event: {
        swap_id: RETRYING_SWAP,
        event: {
          type: "Released",
          content: { next_auto_resume_at_unix_ms: Date.now() + 60_000 },
        },
      },
    } as never),
  );
  await render(store);

  expect(find("swap-start")).not.toBeNull();
  const widget = find("swap-widget")!;
  for (const swapId of [RUNNING_SWAP, RETRYING_SWAP, SAVED_SWAP])
    expect(widget.textContent).not.toContain(swapId);
  expect(
    widget.querySelector(
      '[data-testid="swap-cards"], [data-testid^="swap-card-"], [data-testid^="swap-resume-"], [data-testid="swap-retry-alert"]',
    ),
  ).toBeNull();
  expect(find("widget-notice")).toBeNull();
  await act(async () => find("widget-open-extension")!.click());
  expect(openWallet).toHaveBeenCalledOnce();
  expectNoResume();
});

it("keeps the swap widget in the background behind a setup failure dialog", async () => {
  const store = makeStore(OPEN_WALLET);
  readyToStart(store);
  store.dispatch(
    engineEvent({
      channelName: "SwapDriverTransition",
      event: {
        swap_id: "failed-setup",
        kind: SwapDriverKind.Start,
        flow_id: "flow-1",
        transition: {
          type: "Failed",
          content: {
            kind: SwapSetupErrorKind.Other,
            error: "maker rejected",
          },
        },
      },
    } as never),
  );
  await render(store);

  expect(find("swap-setup-failure-dialog")?.textContent).toContain(
    "The swap could not start",
  );
  expect(find("swap-start")).not.toBeNull();
});

const startStep = (step: "Starting" | "Run") =>
  engineEvent({
    channelName: "SwapStart",
    event: {
      flow_id: "flow-1",
      step: { type: step, content: { swap_id: "started" } },
      answered: false,
    },
  } as never);

it("says that a swap started once it runs, until the user starts the next one", async () => {
  const store = makeStore(OPEN_WALLET);
  readyToStart(store);
  await render(store);

  await act(async () => store.dispatch(startStep("Starting")));
  expect(find("widget-setup-overlay")?.textContent).toContain(
    "Continue in Eigenwallet",
  );
  expect(find("widget-swap-started")).toBeNull();

  await act(async () => store.dispatch(startStep("Run")));
  expect(find("widget-setup-overlay")).toBeNull();
  expect(find("widget-swap-started")?.textContent).toContain(
    "Swap has been started",
  );
  expect(find("swap-start")!.closest("[inert]")).not.toBeNull();

  await act(async () => find("widget-view-swap")!.click());
  expect(openWidgetSwap).toHaveBeenCalledOnce();
  expect(openWidgetSwap).toHaveBeenCalledWith("started");

  await act(async () => find("widget-start-next")!.click());
  expect(find("widget-swap-started")).toBeNull();
  expect(find("swap-start")!.closest("[inert]")).toBeNull();
});

it("says nothing started when the start ends before the swap runs", async () => {
  const store = makeStore(OPEN_WALLET);
  readyToStart(store);
  await render(store);

  await act(async () => store.dispatch(startStep("Starting")));
  await act(async () =>
    store.dispatch(
      engineEvent({
        channelName: "SwapDriverTransition",
        event: {
          swap_id: "started",
          kind: SwapDriverKind.Start,
          flow_id: "flow-1",
          transition: { type: "Cancelled" },
        },
      } as never),
    ),
  );
  expect(find("widget-setup-overlay")).toBeNull();
  expect(find("widget-swap-started")).toBeNull();
});

it("is as tall as its content, also while a CAPTCHA can show", async () => {
  const minHeight = () => getComputedStyle(find("swap-widget")!).minHeight;
  await render(makeStore(OPEN_WALLET));
  expect(minHeight()).toBe("");
  await act(async () => unmount());

  await render(
    makeStore(OPEN_WALLET, {
      captchaChallenges: [
        {
          request_id: "captcha-1",
          site_key: "site-key",
          maker_address: "/dns4/maker.test/tcp/443/wss/p2p/12D3KooWMaker",
          timeout_secs: 300,
          required: false,
          received_at_ms: Date.now(),
        },
      ],
      captchaAside: { request_id: "captcha-1", starts: [] },
    }),
  );
  expect(minHeight()).toBe("");
});

const driverEnded = (transition: object) =>
  engineEvent({
    channelName: "SwapDriverTransition",
    event: {
      swap_id: "started",
      kind: SwapDriverKind.Start,
      flow_id: "flow-1",
      transition,
    },
  } as never);

it.each([
  [
    "stops before its lock",
    { type: "StoppedBeforeLock", content: { kind: SwapSetupErrorKind.Other } },
  ],
  ["ends in setup with nothing to show", { type: "Cancelled" }],
])("takes back that a swap started when it %s", async (_name, transition) => {
  const store = makeStore(OPEN_WALLET);
  readyToStart(store);
  await render(store);
  await act(async () => store.dispatch(startStep("Starting")));
  await act(async () => store.dispatch(startStep("Run")));
  expect(find("widget-swap-started")).not.toBeNull();

  await act(async () => store.dispatch(driverEnded(transition)));
  expect(find("widget-swap-started")).toBeNull();
});

it("still says that a swap started once it ended after its lock", async () => {
  const store = makeStore(OPEN_WALLET);
  readyToStart(store);
  await render(store);
  await act(async () => store.dispatch(startStep("Starting")));
  await act(async () => store.dispatch(startStep("Run")));
  await act(async () =>
    store.dispatch(
      engineEvent({
        channelName: "SwapProgress",
        event: { swap_id: "started", event: { type: "BtcLockPublishInflight" } },
      } as never),
    ),
  );
  await act(async () => store.dispatch(driverEnded({ type: "Completed" })));
  expect(find("widget-swap-started")).not.toBeNull();
});
