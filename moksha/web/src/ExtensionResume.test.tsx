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
import browserTakerReducer, {
  walletReady,
  resumableSwapsReceived,
} from "./browserTakerSlice";
import browserSwapsReducer, {
  swapDriversReceived,
  swapStartStepReceived,
  swapProgressReceived,
  autoResumeRequested,
  autoResumeFailed,
  swapDriverQueryStopped,
} from "./browserSwapsSlice";
import { ExtensionActivity } from "./BrowserTakerPage";
import ExtensionHome from "./ExtensionHome";
import ExtensionConnectionStatus from "./ExtensionConnectionStatus";
import { useEngine } from "./useEngine";
import { SwapDriverKind, SwapDriverPhase } from "gui-shared/models";
import {
  cancelSwap,
  sendCommand,
  requestAutoResume,
  requestSwapDrivers,
} from "./engine";

vi.mock("./extensionApi", () => ({
  extensionApi: () => ({
    browserAction: {
      getUserSettings: vi.fn(async () => ({ isOnToolbar: true })),
    },
    extension: { isAllowedIncognitoAccess: vi.fn(async () => true) },
  }),
}));
vi.mock("./store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));
vi.mock("./engine", () => ({
  sendCommand: vi.fn(async () => {}),
  cancelSwap: vi.fn(async () => {}),
  requestAutoResume: vi.fn(),
  requestSwapDrivers: vi.fn(),
  refreshResumableSwaps: vi.fn(),
}));
vi.mock("./extensionTransport", () => ({
  usesExtension: false,
  openExtensionWallet: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("shows a saved swap without a live driver and resumes its exact ID from the extension home", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("VITE_SITE_URL", "https://demo-mainnet.eigenwallet.org/");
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
      browserTaker: { ...initial, load: { phase: "ready" as const } },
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
  store.dispatch(swapDriversReceived([]));
  store.dispatch(
    resumableSwapsReceived([
      {
        type: "Ready",
        content: {
          swap_id: "saved-swap",
          btc_amount: 100000,
          xmr_amount: 2000000000000,
          btc_lock_fee: 1000,
          cancel_timelock: 20,
          punish_timelock: 40,
          state_name: "btc is locked",
          updated_at: "2026-10-24 09:00:00 UTC",
          warnings: [],
        },
      },
    ]),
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
    expect(element.textContent).not.toContain("Ready to swap");
    expect(element.textContent).not.toContain("Connected site");
    expect(element.textContent).toContain("Start new swap");
    expect(
      element.querySelector(
        '[data-testid="extension-home"] [data-testid="extension-start-new-swap"]',
      ),
    ).toBeNull();
    const start = [...element.querySelectorAll("button")].find(
      (button) => button.textContent === "Start new swap",
    )!;
    expect(
      resume!.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_PRECEDING,
    ).toBeTruthy();
    expect(
      element.querySelector(
        '[data-testid="extension-connection-notch"] [aria-label="How the extension works"]',
      ),
    ).not.toBeNull();
    await act(async () => resume!.click());
    expect(sendCommand).toHaveBeenCalledWith({
      cmd: "resume_swap",
      args: { swap_id: "saved-swap", monero_nodes: expect.any(Array) },
    });
    await act(async () => {
      store.dispatch(autoResumeRequested("startup"));
      store.dispatch(
        autoResumeFailed({
          request_id: "startup",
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
    <>
      <ExtensionConnectionStatus />
      <ExtensionHome
        balance="0 BTC"
        setup={null}
        swaps={<ExtensionActivity engine={engine} />}
      />
    </>
  );
}

it.each([false, true])(
  "can cancel setup before approval (negotiating: %s)",
  async (negotiating) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubEnv("VITE_SITE_URL", "https://demo-mainnet.eigenwallet.org/");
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
    const driver = {
      swap_id: "starting-swap",
      flow_id: "starting-flow",
      kind: SwapDriverKind.Start,
      phase: SwapDriverPhase.Initiating,
    };
    store.dispatch(swapDriversReceived([driver]));
    store.dispatch(
      swapStartStepReceived({
        flow_id: driver.flow_id,
        step: { type: "Starting", content: { swap_id: driver.swap_id } },
        answered: false,
      }),
    );
    if (negotiating) {
      store.dispatch(
        swapProgressReceived({
          swap_id: driver.swap_id,
          event: {
            type: "SwapSetupInflight",
            content: { btc_lock_amount: 100000 },
          },
        }),
      );
    }
    const element = document.createElement("div");
    document.body.append(element);
    const root = createRoot(element);
    function Activity() {
      return <ExtensionActivity engine={useEngine()} />;
    }
    try {
      await act(async () =>
        root.render(
          <Provider store={store}>
            <SnackbarProvider>
              <Activity />
            </SnackbarProvider>
          </Provider>,
        ),
      );
      const button = element.querySelector<HTMLButtonElement>(
        '[data-testid="swap-cancel-starting-swap"]',
      )!;
      expect(button).not.toBeNull();
      expect(button.getAttribute("aria-label")).toBe("Cancel swap");
      expect(button.disabled).toBe(false);
      const card = element.querySelector(
        '[data-testid="swap-card-starting-swap"]',
      )!;
      expect(
        card.querySelector('[data-testid="swap-id-starting-swap"]'),
      ).not.toBeNull();
      expect(card.textContent).toContain("Initiating");
      expect(
        card.querySelector('[data-testid="swap-collapse-starting-swap"]'),
      ).toBeNull();
      const pane = card.querySelector(
        '[data-testid="swap-start-starting-swap"]',
      )!;
      expect(
        pane.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_PRECEDING,
      ).toBeTruthy();
      await act(async () => button.click());
      expect(cancelSwap).toHaveBeenCalledWith(driver.swap_id, true);
      await act(async () =>
        store.dispatch(
          swapDriversReceived([{ ...driver, phase: SwapDriverPhase.Stopping }]),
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
