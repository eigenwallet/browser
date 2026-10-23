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
  walletOperationStarted,
  walletOperationFinished,
  walletSetupConfirmationDismissed,
} from "./browserTakerSlice";
import browserSwapsReducer from "./browserSwapsSlice";
import ExtensionHome from "./ExtensionHome";

vi.mock("./store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));
vi.mock("./ConnectedSites", () => ({ default: () => <div>Swap sites</div> }));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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
        <ExtensionHome swaps={null} setup={null} />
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
      container.querySelector('[data-testid="extension-diagram"]'),
    ).toBeNull();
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
      store.dispatch(walletSetupConfirmationDismissed());
    });
    expect(
      container.querySelector('[data-testid="extension-diagram"]'),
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
        <ExtensionHome swaps={null} setup={null} />
      </Provider>,
    ),
  );
  await act(async () =>
    store.dispatch(
      walletOperationStarted({ operation: WalletOperationKind.Sync }),
    ),
  );
  expect(
    container.querySelector('[data-testid="extension-diagram"]'),
  ).not.toBeNull();
  expect(container.textContent).toContain("Swap sites");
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
        <ExtensionHome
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
    container.querySelector('[data-testid="extension-diagram"]'),
  ).not.toBeNull();
});
