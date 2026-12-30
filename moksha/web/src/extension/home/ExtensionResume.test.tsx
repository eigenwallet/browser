// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { SnackbarProvider } from "notistack";
import {
  ratesReducer,
  settingsReducer,
  p2pReducer,
  rpcReducer,
} from "gui-shared/store";
import { afterEach, expect, it, vi } from "vitest";
import { engineSlice } from "@/state/engineSlice";
import { websiteStartChanged, websitesSlice } from "@/state/websitesSlice";
import { captchaSlice } from "@/state/captchaSlice";
import { walletReady, walletSlice } from "@/state/walletSlice";
import { widgetSlice } from "@/state/widgetSlice";
import {
  browserSettingsSlice,
  setMoneroAddress,
} from "@/state/browserSettingsSlice";
import { swapCardsSlice } from "@/state/swapCardsSlice";
import { swapsSlice, swapDriverQueryStopped } from "@/state/swapsSlice";
import { engineEvent } from "@/protocol/engineEvent";
import engineQueriesReducer, {
  engineQueryFailed,
  engineQueryRequested,
} from "@/state/engineQueriesSlice";
import { ExtensionActivity } from "@/extension/home/ExtensionActivity";
import { PromptWindow } from "@/extension/prompt/promptWindowViews";
import ExtensionHome from "./ExtensionHome";
import { useEngine } from "@/engine-client/useEngine";
import {
  type ResumableSwap,
  SwapDriverKind,
  SwapDriverPhase,
  SwapSetupProgress,
} from "gui-shared/models";
import {
  cancelSetup,
  closeWebsiteStart,
  confirmWebsiteStart,
  sendCommand,
  requestAutoResume,
  requestSwapDrivers,
} from "@/engine-client/engine";
import { historySlice, pastSwapsSlice } from "@/state/historySlice";

vi.mock("@/shared/lib/extensionApi", () => {
  const listeners = { addListener: () => {}, removeListener: () => {} };
  return {
    extensionApi: () => ({
      storage: { onChanged: listeners },
      runtime: {
        sendMessage: async () => [],
        connect: () => ({
          onMessage: listeners,
          onDisconnect: listeners,
          disconnect: () => {},
        }),
      },
    }),
  };
});
vi.mock("@/state/store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));
vi.mock("@/engine-client/engine", () => ({
  sendCommand: vi.fn(async () => {}),
  cancelSetup: vi.fn(async () => {}),
  cancelSwap: vi.fn(async () => {}),
  requestAutoResume: vi.fn(),
  requestSwapDrivers: vi.fn(),
  refreshResumableSwaps: vi.fn(),
  confirmWebsiteStart: vi.fn(async () => {}),
  closeWebsiteStart: vi.fn(async () => {}),
  backWebsiteStart: vi.fn(async () => {}),
}));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("shows a saved swap without a live driver and resumes its exact ID from the extension home", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("VITE_SITE_URL", "https://atomic.orangefren.com/");
  const initial = engineSlice.reducer(undefined, { type: "init" });
  const store = configureStore({
    reducer: {
      engine: engineSlice.reducer,
      websites: websitesSlice.reducer,
      captcha: captchaSlice.reducer,
      history: historySlice.reducer,
      pastSwaps: pastSwapsSlice.reducer,
      wallet: walletSlice.reducer,
      widget: widgetSlice.reducer,
      browserSettings: browserSettingsSlice.reducer,
      swaps: swapsSlice.reducer,
      swapCards: swapCardsSlice.reducer,
      engineQueries: engineQueriesReducer,
      rpc: rpcReducer,
      rates: ratesReducer,
      settings: settingsReducer,
      p2p: p2pReducer,
    },
    preloadedState: {
      engine: { ...initial, lifecycle: { phase: "ready" as const } },
    },
  });
  store.dispatch(
    walletReady({
      fingerprint: "preview",
      address: "test",
      network: "testnet",
      peer_id: "test",
    }),
  );
  store.dispatch(engineEvent({ channelName: "SwapDrivers", event: [] }));
  store.dispatch(engineEvent({ channelName: "SwapDrivers", event: [] }));
  const resumable: ResumableSwap[] = [
    {
      type: "Ready",
      content: {
        swap_id: "saved-swap",
        btc_amount: 100000,
        xmr_amount: 2000000000000,
        maker_peer_id: "maker",
        btc_lock_fee: 1000,
        cancel_timelock: 20,
        punish_timelock: 40,
        state_name: "btc is locked",
        updated_at: "2026-10-24 09:00:00 UTC",
        warnings: [],
      },
    },
  ];
  store.dispatch(
    engineEvent({ channelName: "ResumableSwaps", event: resumable }),
  );
  store.dispatch(
    engineEvent({ channelName: "ResumableSwaps", event: resumable }),
  );
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () =>
      root.render(
        <Provider store={store}>
          <SnackbarProvider>
            <WalletHome />
          </SnackbarProvider>
        </Provider>,
      ),
    );
    const resume = element.querySelector<HTMLButtonElement>(
      '[data-testid="swap-resume-saved-swap"]',
    );
    expect(resume).not.toBeNull();
    await act(async () => resume!.click());
    expect(sendCommand).toHaveBeenCalledWith({
      cmd: "resume_swap",
      args: { swap_id: "saved-swap", monero_nodes: expect.any(Array) },
    });
    await act(async () => {
      store.dispatch(
        engineQueryRequested({ key: "autoResume", requestId: "startup" }),
      );
      store.dispatch(
        engineQueryFailed({
          key: "autoResume",
          requestId: "startup",
          error: "Could not read saved swaps",
        }),
      );
      store.dispatch(swapDriverQueryStopped("Could not read drivers"));
    });
    const autoResumeAlert = [
      ...element.querySelectorAll('[role="alert"]'),
    ].find((alert) =>
      alert.textContent?.includes("Could not auto-resume swaps"),
    )!;
    const driversAlert = [...element.querySelectorAll('[role="alert"]')].find(
      (alert) =>
        alert.textContent?.includes("Could not read active swap drivers"),
    )!;
    await act(async () => {
      autoResumeAlert.querySelector<HTMLButtonElement>("button")!.click();
      driversAlert.querySelector<HTMLButtonElement>("button")!.click();
    });
    expect(requestAutoResume).toHaveBeenCalledOnce();
    expect(requestSwapDrivers).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

function WalletHome() {
  const engine = useEngine();
  return (
    <ExtensionHome setup={null} swaps={<ExtensionActivity engine={engine} />} />
  );
}

it("asks for a website swap's addresses first in the popup, and only a valid answer continues", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("VITE_SITE_URL", "https://atomic.orangefren.com/");
  const store = configureStore({
    reducer: {
      engine: engineSlice.reducer,
      websites: websitesSlice.reducer,
      captcha: captchaSlice.reducer,
      history: historySlice.reducer,
      pastSwaps: pastSwapsSlice.reducer,
      wallet: walletSlice.reducer,
      widget: widgetSlice.reducer,
      browserSettings: browserSettingsSlice.reducer,
      swaps: swapsSlice.reducer,
      swapCards: swapCardsSlice.reducer,
      engineQueries: engineQueriesReducer,
      rpc: rpcReducer,
      rates: ratesReducer,
      settings: settingsReducer,
      p2p: p2pReducer,
    },
  });
  store.dispatch(setMoneroAddress(""));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const confirm = vi.mocked(confirmWebsiteStart);
  const close = vi.mocked(closeWebsiteStart);
  confirm.mockClear();
  close.mockClear();
  store.dispatch(
    websiteStartChanged({
      id: "start",
      origin: "https://shop.example",
      privateWindow: false,
      maker: { label: "Shop maker", peerId: "12D3KooWShopMaker" },
      enteredSats: 10_000,
      step: "details",
    }),
  );
  const element = document.createElement("div");
  document.body.append(element);
  let root = createRoot(element);
  function Activity({ popup }: { popup: boolean }) {
    const engine = useEngine();
    return popup ? (
      <PromptWindow engine={engine} />
    ) : (
      <ExtensionActivity engine={engine} />
    );
  }
  const continueButton = () =>
    element.querySelector<HTMLButtonElement>(
      '[data-testid="swap-addresses-continue"]',
    )!;
  const show = (popup: boolean) =>
    act(async () =>
      root.render(
        <Provider store={store}>
          <SnackbarProvider>
            <Activity popup={popup} />
          </SnackbarProvider>
        </Provider>,
      ),
    );
  try {
    await show(false);
    expect(
      element.querySelector('[data-testid="swap-addresses-pane"]'),
    ).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(element);
    await show(true);
    const notice = () =>
      element.querySelector('[data-testid="swap-step-box-notice"]');
    const moneroField = element.querySelector(
      '[data-testid="swap-addresses-monero"]',
    );
    expect(document.activeElement).toBe(moneroField);
    expect(notice()).toBeNull();

    await act(async () => vi.advanceTimersByTime(999));
    expect(continueButton().disabled).toBe(true);
    await act(async () => vi.advanceTimersByTime(1));
    expect(continueButton().disabled).toBe(false);

    await act(async () => continueButton().click());
    expect(confirm).not.toHaveBeenCalled();
    expect(notice()?.textContent).toBe("Enter a Monero address");
    expect(document.activeElement).toBe(moneroField);

    await act(async () => {
      store.dispatch(setMoneroAddress("the-monero-address"));
    });
    expect(notice()).toBeNull();
    expect(continueButton().disabled).toBe(false);
    expect(document.activeElement).toBe(continueButton());

    const cancel = element.querySelector<HTMLButtonElement>(
      '[data-testid="swap-addresses-cancel"]',
    )!;
    await act(async () => {
      cancel.focus();
      store.dispatch(setMoneroAddress("another-monero-address"));
    });
    expect(document.activeElement).toBe(cancel);

    await act(async () => continueButton().click());
    expect(confirm).toHaveBeenCalledWith("start");
    expect(close).not.toHaveBeenCalled();

    await act(async () => {
      store.dispatch(
        websiteStartChanged({
          id: "start",
          origin: "https://shop.example",
          privateWindow: false,
          maker: { label: "Shop maker", peerId: "12D3KooWShopMaker" },
          enteredSats: 10_000,
          step: "checking",
        }),
      );
    });
    expect(continueButton().disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it.each([false, true])(
  "can cancel setup before approval in the popup (negotiating: %s)",
  async (negotiating) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubEnv("VITE_SITE_URL", "https://atomic.orangefren.com/");
    const store = configureStore({
      reducer: {
        engine: engineSlice.reducer,
        websites: websitesSlice.reducer,
        captcha: captchaSlice.reducer,
        history: historySlice.reducer,
        pastSwaps: pastSwapsSlice.reducer,
        wallet: walletSlice.reducer,
        widget: widgetSlice.reducer,
        browserSettings: browserSettingsSlice.reducer,
        swaps: swapsSlice.reducer,
        swapCards: swapCardsSlice.reducer,
        engineQueries: engineQueriesReducer,
        rpc: rpcReducer,
        rates: ratesReducer,
        settings: settingsReducer,
        p2p: p2pReducer,
      },
    });
    const driver = {
      swap_id: "starting-swap",
      run_id: "run",
      flow_id: "starting-flow",
      kind: SwapDriverKind.Start,
      phase: SwapDriverPhase.Initiating,
    };
    store.dispatch(
      engineEvent({ channelName: "SwapDrivers", event: [driver] }),
    );
    store.dispatch(
      engineEvent({
        channelName: "SwapStart",
        event: {
          flow_id: driver.flow_id,
          step: { type: "Starting", content: { swap_id: driver.swap_id } },
          answered: false,
        },
      }),
    );
    if (negotiating) {
      store.dispatch(
        engineEvent({
          channelName: "SwapStartProgress",
          event: {
            swap_id: driver.swap_id,
            progress: {
              type: "SwapSetup",
              content: SwapSetupProgress.ExchangingKeys,
            },
          },
        }),
      );
    }
    const element = document.createElement("div");
    document.body.append(element);
    const root = createRoot(element);
    function Activity({ popup }: { popup: boolean }) {
      const engine = useEngine();
      return popup ? (
        <PromptWindow engine={engine} />
      ) : (
        <ExtensionActivity engine={engine} />
      );
    }
    const show = (popup: boolean) =>
      act(async () =>
        root.render(
          <Provider store={store}>
            <SnackbarProvider>
              <Activity popup={popup} />
            </SnackbarProvider>
          </Provider>,
        ),
      );
    try {
      await show(false);
      expect(
        element.querySelector('[data-testid="swap-start-starting-swap"]'),
      ).toBeNull();
      await show(true);
      const button = element.querySelector<HTMLButtonElement>(
        '[data-testid="swap-cancel-starting-swap"]',
      )!;
      expect(button.disabled).toBe(false);
      const active = element.querySelector<HTMLElement>(
        '[data-testid="swap-start-checklist"] [data-status="active"]',
      );
      expect(active?.dataset.stage).toBe(
        negotiating ? "ExchangingKeys" : "Starting",
      );
      await act(async () => button.click());
      expect(cancelSetup).toHaveBeenCalledWith(driver.swap_id);
      await act(async () =>
        store.dispatch(
          engineEvent({
            channelName: "SwapDrivers",
            event: [{ ...driver, phase: SwapDriverPhase.Stopping }],
          }),
        ),
      );
      expect(button.disabled).toBe(true);
      expect(button.querySelector('[role="progressbar"]')).not.toBeNull();
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  },
);
