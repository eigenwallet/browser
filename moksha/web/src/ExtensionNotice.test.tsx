import { renderToStaticMarkup } from "react-dom/server";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { expect, it, vi } from "vitest";
import browserTakerReducer from "./browserTakerSlice";
import browserSwapsReducer from "./browserSwapsSlice";
import type { EngineLifecycle } from "./engineLifecycle";
import { ExtensionNotice } from "./ExtensionNotice";
vi.mock("./store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));

function notice(lifecycle: EngineLifecycle) {
  const base = configureStore({
    reducer: {
      browserTaker: browserTakerReducer,
      browserSwaps: browserSwapsReducer,
      rpc: () => ({ state: { approvalRequests: {} } }),
    },
  }).getState();
  const store = configureStore({
    reducer: () => ({
      ...base,
      browserTaker: { ...base.browserTaker, lifecycle },
    }),
  });
  return renderToStaticMarkup(
    <Provider store={store}>
      <ExtensionNotice />
    </Provider>,
  );
}

it.each([
  [{ phase: "ready" } satisfies EngineLifecycle, "Connected"],
  [
    {
      phase: "dead",
      death: { reason: "the engine panicked" },
      wasReady: true,
    } satisfies EngineLifecycle,
    "Disconnected",
  ],
])("names the connection button %#", (lifecycle, name) => {
  const html = notice(lifecycle);
  expect(html).toContain('data-testid="extension-notice"');
  expect(html).toContain(`aria-label="${name}"`);
});
