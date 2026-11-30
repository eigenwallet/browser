// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { afterEach, expect, it, vi } from "vitest";
import RequestActivity from "./RequestActivity";
import { websiteRequestReceived, websitesSlice } from "@/state/websitesSlice";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("moves the wire only for a request that arrives while it shows", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const store = configureStore({ reducer: { websites: websitesSlice.reducer } });
  store.dispatch(websiteRequestReceived());
  const element = document.createElement("div");
  const root = createRoot(element);
  const label = () =>
    element.querySelector('[data-testid="request-activity"]')!.getAttribute(
      "aria-label",
    );
  try {
    await act(async () =>
      root.render(
        <Provider store={store}>
          <RequestActivity />
        </Provider>,
      ),
    );
    expect(label()).toBe("Connection between the site and extension");

    await act(async () => {
      store.dispatch(websiteRequestReceived());
    });
    expect(label()).toBe("Requests moving between the site and extension");
    await act(async () => vi.advanceTimersByTime(10_000));
    expect(label()).toBe("Connection between the site and extension");
  } finally {
    await act(async () => root.unmount());
  }
});
