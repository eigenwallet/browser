import SwapDetailsDialog from "@/features/past-swaps/SwapDetailsDialog";
// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Dialog, DialogTitle } from "@mui/material";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  SwapDriverKind,
  SwapSetupErrorKind,
  WalletOperationKind,
} from "gui-shared/models";
import { SnackbarProvider } from "notistack";
import {
  p2pReducer,
  ratesReducer,
  rpcReducer,
  settingsReducer,
} from "gui-shared/store";
import { engineSlice } from "@/state/engineSlice";
import { connectedWebsitesChanged, websitesSlice } from "@/state/websitesSlice";
import { captchaSlice } from "@/state/captchaSlice";
import { walletReady, walletSlice } from "@/state/walletSlice";
import { swapCardsSlice } from "@/state/swapCardsSlice";
import { swapsSlice } from "@/state/swapsSlice";
import engineQueriesReducer from "@/state/engineQueriesSlice";
import { SWAP_SETUP_ERROR_COPY } from "@/protocol/swapSetupErrors";
import ExtensionHome from "./ExtensionHome";
import { ExtensionActivity } from "@/features/swap/swapPageViews";
import { useEngine } from "@/engine-client/useEngine";
import ExtensionConnectionStatus from "./ExtensionConnectionStatus";
import {
  setPreferredSwapSite,
  browserSettingsSlice,
} from "@/state/browserSettingsSlice";
import { engineEvent } from "@/protocol/engineEvent";
import { historySlice } from "@/state/historySlice";
vi.stubEnv("VITE_SITE_URL", "https://demo-mainnet.eigenwallet.org/");

vi.mock("@/state/store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));
vi.mock("@/engine-client/engine", () => ({
  sendCommand: vi.fn(async () => {}),
  cancelSwap: vi.fn(async () => {}),
  requestAutoResume: vi.fn(),
  requestSwapDrivers: vi.fn(),
  refreshResumableSwaps: vi.fn(),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("browser", {
    browserAction: {
      getUserSettings: vi.fn(async () => ({ isOnToolbar: true })),
    },
    extension: { isAllowedIncognitoAccess: vi.fn(async () => true) },
  });
  vi.stubEnv("VITE_SITE_URL", "https://demo-mainnet.eigenwallet.org/");
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(20, 20, 300, 60),
  );
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function walletStore() {
  const store = configureStore({
    reducer: {
      engine: engineSlice.reducer,
      websites: websitesSlice.reducer,
      captcha: captchaSlice.reducer,
      history: historySlice.reducer,
      wallet: walletSlice.reducer,
      browserSettings: browserSettingsSlice.reducer,
      swaps: swapsSlice.reducer,
      swapCards: swapCardsSlice.reducer,
      engineQueries: engineQueriesReducer,
      rpc: () => ({ state: { approvalRequests: {} } }),
    },
  });
  store.dispatch(
    walletReady({
      fingerprint: "test-wallet",
      address: "test-address",
      network: "testnet",
      peer_id: "test-peer",
    }),
  );
  return store;
}

it.each(["wallet operation", "modal"])(
  "closes the help popover permanently when a %s interrupts it",
  async (prompt) => {
    const store = walletStore();
    const page = (modal = false) => (
      <Provider store={store}>
        <ExtensionConnectionStatus />
        <ExtensionHome balance={<span>0 BTC</span>} swaps={null} setup={null} />
        {modal && (
          <Dialog open>
            <DialogTitle>Review request</DialogTitle>
          </Dialog>
        )}
      </Provider>
    );
    await act(async () => root.render(page()));
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="How the extension works"]',
        )!
        .click(),
    );
    expect(document.body.textContent).toContain(
      "Your wallet, connected to swap sites",
    );

    await act(async () => {
      if (prompt === "modal") root.render(page(true));
      else
        store.dispatch(
          engineEvent({
            channelName: "WalletOperationStarted",
            event: { operation: WalletOperationKind.Setup },
          }),
        );
    });
    expect(
      container.querySelector('[data-testid="extension-dashboard"]'),
    ).not.toBeNull();
    expect(document.body.textContent).not.toContain(
      "Your wallet, connected to swap sites",
    );

    await act(async () => {
      if (prompt === "modal") root.render(page());
      else
        store.dispatch(
          engineEvent({
            channelName: "WalletOperationFinished",
            event: {
              operation: WalletOperationKind.Setup,
              outcome: { type: "Completed" },
            },
          }),
        );
    });
    expect(
      container.querySelector('[data-testid="extension-dashboard"]'),
    ).not.toBeNull();
    expect(document.body.textContent).not.toContain(
      "Your wallet, connected to swap sites",
    );
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="How the extension works"]',
        )!
        .click(),
    );
    expect(document.body.textContent).toContain(
      "Your wallet, connected to swap sites",
    );
  },
);

it("opens the configured site, then returns to an actual connected site without a home-page picker", async () => {
  const store = walletStore();
  store.dispatch(setPreferredSwapSite("https://atomic.orangefren.com"));
  const sendMessage = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal("browser", {
    browserAction: {
      getUserSettings: vi.fn(async () => ({ isOnToolbar: true })),
    },
    extension: { isAllowedIncognitoAccess: vi.fn(async () => true) },
    runtime: { sendMessage },
  });
  await act(async () =>
    root.render(
      <Provider store={store}>
        <ExtensionConnectionStatus />
        <ExtensionHome balance={<span>0 BTC</span>} setup={null} swaps={null} />
      </Provider>,
    ),
  );
  const button = () =>
    [...container.querySelectorAll("button")].find((b) =>
      /Start new swap/.test(b.textContent ?? ""),
    )!;
  expect(container.textContent).not.toContain("Choose another site");
  expect(container.querySelector('a[href="#settings"]')).not.toBeNull();
  await act(async () => button().click());
  expect(sendMessage).toHaveBeenLastCalledWith({
    type: "moksha-open-site",
    origin: "https://atomic.orangefren.com",
  });
  await act(async () => {
    store.dispatch(
      connectedWebsitesChanged([
        { origin: "https://demo-mainnet.eigenwallet.org", privateWindow: false },
      ]),
    );
  });
  try {
    expect(button().textContent).toContain("Start new swap");
    expect(
      container.querySelector('[data-testid="extension-dashboard"]')
        ?.textContent,
    ).not.toContain("Start new swap");
    expect(
      container
        .querySelector('[data-testid="extension-connection-notch"]')
        ?.contains(button()),
    ).toBe(true);
    await act(async () => button().click());
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: "moksha-open-site",
      origin: "https://demo-mainnet.eigenwallet.org",
    });
  } finally {
    await act(async () => {
      store.dispatch(connectedWebsitesChanged([]));
    });
  }
  expect(button().textContent).toContain("Start new swap");
});

const renderHome = (
  store: ReturnType<typeof walletStore>,
  swaps: ReactNode,
  dialogPurpose?: string,
) =>
  act(async () =>
    root.render(
      <Provider store={store}>
        <ExtensionConnectionStatus />
        <ExtensionHome balance={<span>0 BTC</span>} swaps={swaps} setup={null} />
        {dialogPurpose && (
          <Dialog open data-dialog-purpose={dialogPurpose}>
            <DialogTitle>{dialogPurpose}</DialogTitle>
          </Dialog>
        )}
      </Provider>,
    ),
  );

const receiveCaptcha = (store: ReturnType<typeof walletStore>) =>
  store.dispatch(
    engineEvent({
      channelName: "CaptchaChallenge",
      event: {
        request_id: "pending",
        site_key: "key",
        required: true,
        other_methods_running: false,
        timeout_secs: 120,
      },
    }),
  );

it.each<[string, (store: ReturnType<typeof walletStore>) => Promise<void>]>([
  [
    "background wallet sync",
    async (store) => {
      await renderHome(store, null);
      await act(async () =>
        store.dispatch(
          engineEvent({
            channelName: "WalletOperationStarted",
            event: { operation: WalletOperationKind.Sync },
          }),
        ),
      );
      expect(container.textContent).toContain("Start new swap");
    },
  ],
  [
    "the read-only swap details dialog",
    async (store) => {
      await renderHome(
        store,
        <SwapDetailsDialog
          swapId="details"
          details={{
            makerAddress: null,
            btcAmount: null,
            xmrAmount: null,
            btcLockFee: null,
            cancelTimelock: null,
            punishTimelock: null,
          }}
        />,
      );
      await act(async () =>
        container
          .querySelector<HTMLButtonElement>(
            '[data-testid="swap-details-open-details"]',
          )!
          .click(),
      );
      expect(
        document.querySelector('[data-testid="swap-details-dialog-details"]'),
      ).not.toBeNull();
    },
  ],
  [
    "a CAPTCHA dialog",
    async (store) => {
      receiveCaptcha(store);
      await renderHome(store, null, "captcha");
    },
  ],
  [
    "an approval dialog",
    async (store) => {
      receiveCaptcha(store);
      await renderHome(store, null, "approval");
    },
  ],
])("keeps the dashboard behind %s", async (_, interrupt) => {
  await interrupt(walletStore());
  expect(
    container.querySelector('[data-testid="extension-dashboard"]'),
  ).not.toBeNull();
  expect(container.textContent).toContain("0 BTC");
});

function stoppedSetupStore() {
  const store = configureStore({
    reducer: {
      engine: engineSlice.reducer,
      websites: websitesSlice.reducer,
      captcha: captchaSlice.reducer,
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
    },
  });
  store.dispatch(
    walletReady({
      fingerprint: "test-wallet",
      address: "test-address",
      network: "testnet",
      peer_id: "test-peer",
    }),
  );
  store.dispatch(
    engineEvent({
      channelName: "SwapStart",
      event: {
        flow_id: "stopped-flow",
        step: { type: "Starting", content: { swap_id: "stopped-swap" } },
        answered: false,
      },
    }),
  );
  store.dispatch(
    engineEvent({
      channelName: "SwapDriverTransition",
      event: {
        swap_id: "stopped-swap",
        kind: SwapDriverKind.Start,
        flow_id: "stopped-flow",
        transition: {
          type: "Failed",
          content: { error: "no maker", kind: SwapSetupErrorKind.WalletBusy },
        },
      },
    }),
  );
  return store;
}

it("keeps the stopped setup's frame, and not the dashboard, behind its dialog", async () => {
  const store = stoppedSetupStore();
  function Activity() {
    return <ExtensionActivity engine={useEngine()} />;
  }
  await act(async () =>
    root.render(
      <Provider store={store}>
        <SnackbarProvider>
          <ExtensionHome
            balance={<span>0 BTC</span>}
            swaps={<Activity />}
            setup={null}
          />
        </SnackbarProvider>
      </Provider>,
    ),
  );
  expect(
    document.querySelector('[data-testid="swap-setup-failure-dialog"]'),
  ).not.toBeNull();
  const frame = container.querySelector(
    '[data-testid="swap-setup-stopped-stopped-swap"]',
  );
  expect(frame).not.toBeNull();
  const copy = SWAP_SETUP_ERROR_COPY[SwapSetupErrorKind.WalletBusy];
  expect(frame?.textContent).toContain("Swap offer");
  expect(frame?.textContent).not.toContain(copy.title);
  expect(frame?.textContent).not.toContain(copy.body);
  expect(
    container.querySelector('[data-testid="extension-dashboard"]'),
  ).toBeNull();
});
