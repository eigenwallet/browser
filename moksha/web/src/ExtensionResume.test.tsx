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
import { afterEach, expect, it, vi } from "vitest";
import browserTakerReducer, {
  walletReady,
  resumableSwapsReceived,
  setMoneroAddress,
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
import { websiteStartReceived } from "./websiteStart";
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
const transport = vi.hoisted(() => ({ website: false }));
vi.mock("./extensionTransport", () => ({
  get usesExtension() {
    return transport.website;
  },
  openExtensionWallet: vi.fn(),
  subscribeExtensionOpenFailure: () => () => {},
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

it("asks for a website swap's addresses first, and only a valid answer continues", async () => {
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
  store.dispatch(setMoneroAddress(""));
  const confirm = vi.fn(async () => {});
  const close = vi.fn(async () => {});
  websiteStartReceived(
    {
      id: "start",
      origin: "https://shop.example",
      lockSats: 10_000,
      step: "details",
    },
    confirm,
    close,
  );
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  function Activity() {
    return <ExtensionActivity engine={useEngine()} />;
  }
  const continueButton = () =>
    element.querySelector<HTMLButtonElement>(
      '[data-testid="swap-addresses-continue"]',
    )!;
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
    expect(continueButton().disabled).toBe(true);

    await act(async () => {
      store.dispatch(setMoneroAddress("the-monero-address"));
    });
    expect(continueButton().disabled).toBe(false);
    await act(async () => continueButton().click());
    expect(confirm).toHaveBeenCalledWith("start");
    expect(close).not.toHaveBeenCalled();

    await act(async () => {
      websiteStartReceived(
        {
          id: "start",
          origin: "https://shop.example",
          lockSats: 10_000,
          step: "checking",
        },
        confirm,
        close,
      );
    });
    expect(continueButton().disabled).toBe(true);
  } finally {
    await act(async () => {
      websiteStartReceived(null, confirm, close);
      root.unmount();
    });
    element.remove();
  }
});

it("keeps the box behind a website's offer, which it cannot answer", async () => {
  transport.website = true;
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
    expect(
      element.querySelector('[data-testid="lock-bitcoin-wait"]')?.textContent,
    ).toContain("Answer the offer in the extension");
    expect(
      document.querySelector(
        '[data-testid="lock-bitcoin-popup"] [data-testid="accept-offer-in-extension"]',
      ),
    ).not.toBeNull();
    expect(document.querySelector('[data-testid="lock-bitcoin-deny"]')).toBe(
      null,
    );
    expect(document.querySelector('[data-testid="lock-bitcoin-confirm"]')).toBe(
      null,
    );
  } finally {
    transport.website = false;
    await act(async () => root.unmount());
    element.remove();
  }
});

it.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
])(
  "can cancel setup before approval (negotiating: %s, website: %s)",
  async (negotiating, website) => {
    transport.website = website;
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
      const frame = element.querySelector(
        '[data-testid="swap-start-starting-swap"]',
      )!;
      expect(frame.contains(button)).toBe(true);
      expect(frame.textContent).toContain("Waiting for the offer");
      expect(frame.textContent).toContain(
        negotiating
          ? "Asking the maker how much Monero you get for"
          : "Getting your swap ready",
      );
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
      transport.website = false;
      await act(async () => root.unmount());
      element.remove();
    }
  },
);
