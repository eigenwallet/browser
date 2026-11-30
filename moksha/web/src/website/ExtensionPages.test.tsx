import packageJson from "../../package.json";
import { renderToStaticMarkup } from "react-dom/server";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { afterEach, expect, it, vi } from "vitest";
import { engineSlice } from "@/state/engineSlice";
import { websitesSlice } from "@/state/websitesSlice";
import { swapCardsSlice } from "@/state/swapCardsSlice";
import { swapsSlice } from "@/state/swapsSlice";
vi.mock("@/state/store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it.each(["mainnet", "testnet"])("requires the unsigned flag for %s, even in development", async (network) => {
  vi.stubEnv("VITE_EXTENSION_DEVELOPMENT", "true");
  vi.stubEnv("VITE_NETWORK", network);
  vi.resetModules();
  const { ExtensionConnectPage } = await import("./ExtensionNotice");
  const store = configureStore({
    reducer: {
      engine: engineSlice.reducer,
      websites: websitesSlice.reducer,
      swaps: swapsSlice.reducer,
      swapCards: swapCardsSlice.reducer,
      rpc: () => ({ state: { approvalRequests: {} } }),
    },
  });
  const page = () => renderToStaticMarkup(
    <Provider store={store}><ExtensionConnectPage died={null} /></Provider>,
  );
  vi.stubEnv("VITE_ALLOW_UNSIGNED_EXTENSION", "0");
  expect(page()).toContain(`eigenwallet-${network}-${packageJson.version}.xpi`);
  expect(page()).not.toContain("-unsigned.xpi");
  vi.stubEnv("VITE_ALLOW_UNSIGNED_EXTENSION", "1");
  const html = page();
  expect(html).toContain(`moksha-${network}-${packageJson.version}-unsigned.xpi`);
  expect(html).toContain("Firefox Developer Edition");
  expect(html).not.toContain(`eigenwallet-${network}-${packageJson.version}.xpi`);
});
