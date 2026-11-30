import { renderToStaticMarkup } from "react-dom/server";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { expect, it, vi } from "vitest";
import { engineSlice } from "@/state/engineSlice";
import { websitesSlice } from "@/state/websitesSlice";
import { swapCardsSlice } from "@/state/swapCardsSlice";
import { swapsSlice } from "@/state/swapsSlice";
import type { EngineLifecycle } from "@/protocol/engineLifecycle";
import { ExtensionNotice } from "./ExtensionNotice";
import { walletSlice } from "@/state/walletSlice";
vi.mock("@/state/store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));

function notice(lifecycle: EngineLifecycle) {
  const base = configureStore({
    reducer: {
      engine: engineSlice.reducer,
      websites: websitesSlice.reducer,
      wallet: walletSlice.reducer,
      swaps: swapsSlice.reducer,
      swapCards: swapCardsSlice.reducer,
      rpc: () => ({ state: { approvalRequests: {} } }),
    },
  }).getState();
  const store = configureStore({
    reducer: () => ({
      ...base,
      engine: { ...base.engine, lifecycle },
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
