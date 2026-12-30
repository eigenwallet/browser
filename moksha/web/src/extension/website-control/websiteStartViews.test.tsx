// @vitest-environment jsdom
import { configureStore } from "@reduxjs/toolkit";
import { settingsReducer } from "gui-shared/store";
import { SnackbarProvider } from "notistack";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WebsiteStartPane } from "./websiteStartViews";
import { websitesSlice, websiteStartChanged } from "@/state/websitesSlice";
import {
  browserSettingsSlice,
  setBitcoinRefundAddress,
} from "@/state/browserSettingsSlice";
import { swapsSlice } from "@/state/swapsSlice";
import type { EngineState } from "@/engine-client/useEngine";

vi.mock("@/state/store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));
vi.mock("@/engine-client/engine", () => ({
  backWebsiteStart: vi.fn(),
  closeWebsiteStart: vi.fn(async () => {}),
  confirmWebsiteStart: vi.fn(async () => {}),
}));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("shows a refund address that another extension page entered", async () => {
  const store = configureStore({
    reducer: {
      websites: websitesSlice.reducer,
      browserSettings: browserSettingsSlice.reducer,
      swaps: swapsSlice.reducer,
      settings: settingsReducer,
    },
  });
  store.dispatch(
    websiteStartChanged({
      id: "start",
      origin: "https://shop.test",
      privateWindow: false,
      maker: { label: "maker", peerId: "peer" },
      enteredSats: 810_000,
      step: "details",
    }),
  );
  const engine = {
    run: vi.fn(() => new Promise(() => {})),
    lifecycle: { phase: "ready" },
  } as unknown as EngineState;
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <Provider store={store}>
        <SnackbarProvider>
          <WebsiteStartPane engine={engine} />
        </SnackbarProvider>
      </Provider>,
    );
  });
  const field = () =>
    container.querySelector<HTMLTextAreaElement>(
      '[data-testid="swap-addresses-refund"]',
    );
  expect(field()).toBeNull();

  await act(async () => {
    store.dispatch(setBitcoinRefundAddress("tb1qother"));
  });
  expect(field()?.value).toBe("tb1qother");

  await act(async () => {
    store.dispatch(setBitcoinRefundAddress(""));
  });
  expect(field()).toBeNull();
  await act(async () => root.unmount());
});
