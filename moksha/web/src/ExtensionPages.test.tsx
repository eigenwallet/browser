import packageJson from "../package.json";
import { renderToStaticMarkup } from "react-dom/server";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { afterEach, expect, it, vi } from "vitest";
import browserTakerReducer from "./browserTakerSlice";
import browserSwapsReducer from "./browserSwapsSlice";
import { ExtensionConnectPage } from "./ExtensionNotice";
vi.mock("./store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

it.each(["mainnet", "testnet"])("requires the unsigned flag for %s, even in development", (network) => {
  vi.stubEnv("VITE_EXTENSION_DEVELOPMENT", "true");
  const store = configureStore({
    reducer: {
      browserTaker: browserTakerReducer,
      browserSwaps: browserSwapsReducer,
      rpc: () => ({ state: { approvalRequests: {} } }),
    },
  });
  const initial = store.getState();
  const networkStore = configureStore({
    reducer: () => ({
      ...initial,
      browserTaker: { ...initial.browserTaker, network },
    }),
  });
  const page = () => renderToStaticMarkup(
    <Provider store={networkStore}><ExtensionConnectPage died={null} /></Provider>,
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
