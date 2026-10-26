import SwapDetailsDialog from "./SwapDetailsDialog";
// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Dialog, DialogTitle } from "@mui/material";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WalletOperationKind } from "gui-shared/models";
import browserTakerReducer, {
  walletReady,
  captchaChallengeReceived,
  walletOperationStarted,
  walletOperationFinished,
} from "./browserTakerSlice";
import browserSwapsReducer from "./browserSwapsSlice";
import ExtensionHome from "./ExtensionHome";
import ExtensionConnectionStatus from "./ExtensionConnectionStatus";
import { websiteConnected } from "./extensionConnections";
import { setPreferredSwapSite } from "./browserTakerSlice";
vi.stubEnv("VITE_SITE_URL", "https://demo-mainnet.eigenwallet.org/");

vi.mock("./store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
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

it.each(["wallet operation", "modal"])(
  "closes the help popover permanently when a %s interrupts it",
  async (prompt) => {
    const store = configureStore({
      reducer: {
        browserTaker: browserTakerReducer,
        browserSwaps: browserSwapsReducer,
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
          walletOperationStarted({ operation: WalletOperationKind.Setup }),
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
          walletOperationFinished({
            operation: WalletOperationKind.Setup,
            outcome: { type: "Completed" },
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

it("keeps site controls visible during background wallet sync", async () => {
  const store = configureStore({
    reducer: {
      browserTaker: browserTakerReducer,
      browserSwaps: browserSwapsReducer,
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
  await act(async () =>
    root.render(
      <Provider store={store}>
        <ExtensionConnectionStatus />
        <ExtensionHome balance={<span>0 BTC</span>} swaps={null} setup={null} />
      </Provider>,
    ),
  );
  await act(async () =>
    store.dispatch(
      walletOperationStarted({ operation: WalletOperationKind.Sync }),
    ),
  );
  expect(
    container.querySelector('[data-testid="extension-dashboard"]'),
  ).not.toBeNull();
  expect(container.textContent).toContain("Start new swap");
});

it("keeps the connection diagram behind the read-only swap details dialog", async () => {
  const store = configureStore({
    reducer: {
      browserTaker: browserTakerReducer,
      browserSwaps: browserSwapsReducer,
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
  await act(async () =>
    root.render(
      <Provider store={store}>
        <ExtensionConnectionStatus />
        <ExtensionHome
          balance={<span>0 BTC</span>}
          setup={null}
          swaps={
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
            />
          }
        />
      </Provider>,
    ),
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
  expect(
    container.querySelector('[data-testid="extension-dashboard"]'),
  ).not.toBeNull();
});

it("opens the configured site, then returns to an actual connected site without a home-page picker", async () => {
  const store = configureStore({
    reducer: {
      browserTaker: browserTakerReducer,
      browserSwaps: browserSwapsReducer,
      rpc: () => ({ state: { approvalRequests: {} } }),
    },
  });
  store.dispatch(
    walletReady({
      fingerprint: "test",
      address: "test",
      network: "testnet",
      peer_id: "test",
    }),
  );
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
  let disconnect: () => void = () => {};
  await act(async () => {
    disconnect = websiteConnected(
      "https://demo-mainnet.eigenwallet.org",
      false,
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
    await act(async () => disconnect());
  }
  expect(button().textContent).toContain("Start new swap");
});

it("keeps the dashboard behind CAPTCHA and approval dialogs", async () => {
  const store = configureStore({
    reducer: {
      browserTaker: browserTakerReducer,
      browserSwaps: browserSwapsReducer,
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
  store.dispatch(
    captchaChallengeReceived({
      request_id: "pending",
      site_key: "key",
      required: true,
      timeout_secs: 120,
      received_at_ms: Date.now(),
    }),
  );
  const page = (purpose: string) => (
    <Provider store={store}>
      <ExtensionHome balance={<span>0 BTC</span>} swaps={null} setup={null} />
      <Dialog open data-dialog-purpose={purpose}>
        <DialogTitle>{purpose}</DialogTitle>
      </Dialog>
    </Provider>
  );
  await act(async () => root.render(page("captcha")));
  expect(
    container.querySelector('[data-testid="extension-dashboard"]'),
  ).not.toBeNull();
  expect(container.textContent).toContain("0 BTC");
  await act(async () => root.render(page("approval")));
  expect(
    container.querySelector('[data-testid="extension-dashboard"]'),
  ).not.toBeNull();
});
