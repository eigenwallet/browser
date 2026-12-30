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
import {
  engineSlice,
  engineDeathReceived,
  engineLoadChanged,
} from "@/state/engineSlice";
import { websitesSlice } from "@/state/websitesSlice";
import { captchaSlice } from "@/state/captchaSlice";
import { makerSlice } from "@/state/makerSlice";
import { swapCardsSlice } from "@/state/swapCardsSlice";
import { swapsSlice } from "@/state/swapsSlice";
import engineQueriesReducer from "@/state/engineQueriesSlice";
import BrowserTakerPage from "@/app/BrowserTakerPage";
import { browserSettingsSlice } from "@/state/browserSettingsSlice";
import { walletSlice } from "@/state/walletSlice";
import { widgetSlice } from "@/state/widgetSlice";
import { historySlice, pastSwapsSlice } from "@/state/historySlice";
import { walletSyncSlice } from "@/state/walletSyncSlice";
import { devAlertsSlice } from "@/state/devAlertsSlice";
import { releaseSlice } from "@/state/releaseSlice";
import { untilDialogGone } from "@/shared/test/testSupport";

vi.mock("@/extension/prompt/promptWindow", () => ({ PROMPT_WINDOW: false }));
vi.mock("@/state/store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));
vi.mock("@/engine-client/engine", () => ({
  sendCommand: vi.fn(async () => {}),
  reloadEngine: vi.fn(async () => {}),
  requestAutoResume: vi.fn(),
  requestSwapDrivers: vi.fn(),
  refreshResumableSwaps: vi.fn(),
  refreshWalletTransactions: vi.fn(),
  loadOlderPastSwaps: vi.fn(),
  requestBitcoinLockEstimate: vi.fn(),
}));
function makeStore() {
  return configureStore({
    reducer: {
      engine: engineSlice.reducer,
      websites: websitesSlice.reducer,
      captcha: captchaSlice.reducer,
      maker: makerSlice.reducer,
      history: historySlice.reducer,
      pastSwaps: pastSwapsSlice.reducer,
      wallet: walletSlice.reducer,
      walletSync: walletSyncSlice.reducer,
      devAlerts: devAlertsSlice.reducer,
      release: releaseSlice.reducer,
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
  vi.stubEnv("VITE_SITE_URL", "https://atomic.orangefren.com/");
  const listeners = { addListener: vi.fn(), removeListener: vi.fn() };
  vi.stubGlobal("browser", {
    browserAction: {
      getUserSettings: vi.fn(async () => ({ isOnToolbar: true })),
      onUserSettingsChanged: listeners,
    },
    extension: {
      isAllowedIncognitoAccess: vi.fn(async () => true),
    },
    storage: { onChanged: listeners },
    runtime: {
      sendMessage: vi.fn(async () => []),
      connect: () => ({
        onMessage: listeners,
        onDisconnect: listeners,
        disconnect: vi.fn(),
      }),
    },
  });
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

const dialogElement = () =>
  document.querySelector<HTMLElement>('[data-testid="engine-died-dialog"]')!;

const closeBy: Record<string, () => void> = {
  Ignore: () =>
    document
      .querySelector<HTMLElement>('[data-testid="engine-died-ignore"]')!
      .click(),
  Escape: () =>
    document
      .querySelector('[role="dialog"]')!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
};

async function renderDeath() {
  const store = makeStore();
  store.dispatch(engineLoadChanged({ phase: "ready" }));
  await render(store);
  await act(async () => {
    store.dispatch(
      engineDeathReceived({ reason: "RuntimeError: unreachable" }),
    );
  });
  expect(dialogElement()).not.toBeNull();
}

it.each(Object.keys(closeBy))(
  "closes the death dialog with %s and keeps the death notice",
  async (way) => {
    await renderDeath();

    await act(async () => closeBy[way]());
    await untilDialogGone();

    expect(testId("engine-died-dialog")).toBeNull();
    expect(testId("engine-died")?.textContent).toContain(
      "RuntimeError: unreachable",
    );
  },
);

it("keeps the death dialog open on a click outside it", async () => {
  await renderDeath();

  const container = dialogElement().querySelector(".MuiDialog-container")!;
  await act(async () => {
    container.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    container.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await act(() => new Promise((resolve) => setTimeout(resolve, 500)));

  expect(testId("engine-died-dialog")).not.toBeNull();
});
