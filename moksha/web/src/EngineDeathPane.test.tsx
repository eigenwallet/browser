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
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import browserTakerReducer, {
  engineDeathReceived,
  engineLoadChanged,
} from "./browserTakerSlice";
import browserSwapsReducer from "./browserSwapsSlice";
import BrowserTakerPage from "./BrowserTakerPage";

vi.mock("./promptWindow", () => ({ PROMPT_WINDOW: false }));
vi.mock("./store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));
vi.mock("./engine", () => ({
  sendCommand: vi.fn(async () => {}),
  reloadEngine: vi.fn(async () => {}),
  requestAutoResume: vi.fn(),
  requestSwapDrivers: vi.fn(),
  refreshResumableSwaps: vi.fn(),
  refreshWalletTransactions: vi.fn(),
  loadOlderPastSwaps: vi.fn(),
  requestBitcoinLockEstimate: vi.fn(),
  subscribeExtensionReviews: () => () => {},
  extensionReviewsSnapshot: () => 0,
}));
vi.mock("./extensionTransport", () => ({
  usesExtension: false,
  openExtensionWallet: vi.fn(),
  subscribeExtensionOpenFailure: () => () => {},
}));
vi.mock("./SwapTutorial.tsx", () => ({ default: () => null }));

function makeStore() {
  return configureStore({
    reducer: {
      browserTaker: browserTakerReducer,
      browserSwaps: browserSwapsReducer,
      rpc: rpcReducer,
      rates: ratesReducer,
      settings: settingsReducer,
      p2p: p2pReducer,
    },
  });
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
          <BrowserTakerPage />
        </SnackbarProvider>
      </Provider>,
    ),
  );
  unmount = () => {
    root.unmount();
    element.remove();
  };
}

const testId = (id: string) => document.querySelector(`[data-testid="${id}"]`);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("VITE_SITE_URL", "https://demo-mainnet.eigenwallet.org/");
});

afterEach(async () => {
  await act(async () => unmount());
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("keeps the application with the death pane when a loaded engine dies", async () => {
  const store = makeStore();
  store.dispatch(engineLoadChanged({ phase: "ready" }));
  await render(store);
  await act(async () => {
    store.dispatch(
      engineDeathReceived({ reason: "RuntimeError: unreachable" }),
    );
  });
  expect(testId("engine-load")).toBeNull();
  expect(testId("engine-died-dialog")?.textContent).toContain(
    "RuntimeError: unreachable",
  );
});

it("keeps the load page when the engine dies while it loads", async () => {
  const store = makeStore();
  await render(store);
  await act(async () => {
    store.dispatch(
      engineDeathReceived({ reason: "RuntimeError: unreachable" }),
    );
  });
  expect(testId("engine-died-dialog")).toBeNull();
  expect(testId("engine-load")?.textContent).toContain(
    "RuntimeError: unreachable",
  );
});
