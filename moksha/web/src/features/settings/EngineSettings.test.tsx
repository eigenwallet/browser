// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BitcoinNetwork } from "gui-shared/models";
import {
  browserSettingsSlice,
  selectEndpoints,
  setEsploraUrl,
  setMoneroLockConfirmations,
  setSyncServers,
  walletSetupSent,
} from "@/state/browserSettingsSlice";
import { walletReady, walletSlice } from "@/state/walletSlice";
import { engineResourcesSlice } from "@/features/diagnostics/engineResourcesSlice";
import { engineEvent } from "@/protocol/engineEvent";
import { ThemeProvider } from "@mui/material/styles";
import { Theme } from "gui-shared/components";
import { browserThemes } from "@/app/theme";
import { endpointUrls } from "@/shared/lib/endpoints";
import EngineSettings, { type ShownEngineLifecycle } from "./EngineSettings";

vi.mock("@/state/store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));
vi.mock("@/engine-client/engine", () => ({
  reloadEngine: vi.fn(async () => {}),
  closeWallet: vi.fn(async () => {}),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("VITE_MOKSHA_VERSION", "0.13.0");
  vi.stubEnv("VITE_CORE_VERSION", "5.0.1");
  vi.stubEnv("VITE_GIT_COMMIT", "d8837d9ac0ffee");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function makeStore() {
  return configureStore({
    reducer: {
      browserSettings: browserSettingsSlice.reducer,
      wallet: walletSlice.reducer,
      engineResources: engineResourcesSlice.reducer,
    },
  });
}

async function show(lifecycle: ShownEngineLifecycle, store = makeStore()) {
  await act(async () =>
    root.render(
      <Provider store={store}>
        <ThemeProvider theme={browserThemes[Theme.Dark]}>
          <EngineSettings lifecycle={lifecycle} />
        </ThemeProvider>
      </Provider>,
    ),
  );
  return store;
}

const item = (testId: string) =>
  container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

it.each<[ShownEngineLifecycle, string]>([
  [{ phase: "ready" }, "Running"],
  [
    { phase: "dead", death: { reason: "RuntimeError: unreachable" }, wasReady: true },
    "Stopped",
  ],
])("names the phase of %o", async (lifecycle, word) => {
  await show(lifecycle);
  expect(item("settings-engine-state")?.textContent).toBe(word);
  expect(item("extension-engine-restart")?.textContent).toBe(
    "Restart wallet engine",
  );
  expect(item("app-diagnostics-open")?.getAttribute("href")).toBe(
    "#diagnostics/overview",
  );
});

it("shows the open wallet, the memory and the build of a running engine", async () => {
  const store = makeStore();
  store.dispatch(
    walletReady({
      fingerprint: "7f3a91c2",
      address: "bcrt1qreceive",
      network: "testnet",
      peer_id: "peer",
    }),
  );
  await show({ phase: "ready" }, store);
  const card = item("settings-engine-card")?.textContent;
  expect(card).toContain("Wallet 7f3a91c2 open");
  expect(card).not.toContain("MiB");
  expect(card).toContain("v0.13.0");
  expect(card).toContain("core 5.0.1 · d8837d9ac");

  await act(async () =>
    store.dispatch(
      engineEvent({
        channelName: "MemoryUsage",
        event: { bytes: 96 * 1024 * 1024 },
      }),
    ),
  );
  expect(item("settings-engine-card")?.textContent).toContain(
    "Wallet 7f3a91c2 open · 96.0 MiB",
  );
});

it("says why a stopped engine stopped, and that no wallet is open on a running one", async () => {
  await show({
    phase: "dead",
    death: { reason: "RuntimeError: unreachable" },
    wasReady: true,
  });
  expect(item("settings-engine-card")?.textContent).toContain(
    "RuntimeError: unreachable",
  );
  await show({ phase: "ready" });
  expect(item("settings-engine-card")?.textContent).toContain("No wallet open");
});

it("lists what waits for a restart, and makes the restart the main button then", async () => {
  const store = makeStore();
  store.dispatch(
    walletSetupSent({
      esplora_urls: endpointUrls(selectEndpoints(store.getState()).esploraUrl),
      sync_servers: [],
      network: BitcoinNetwork.Testnet,
      monero_double_spend_safe_confirmations: 5,
      enable_apollo: true,
    }),
  );
  store.dispatch(
    walletReady({
      fingerprint: "7f3a91c2",
      address: "bcrt1qreceive",
      network: "testnet",
      peer_id: "peer",
    }),
  );
  await show({ phase: "ready" }, store);
  expect(item("settings-engine-awaiting")).toBeNull();
  expect(item("extension-engine-restart")?.className).toContain(
    "MuiButton-outlined",
  );

  await act(async () => {
    store.dispatch(setMoneroLockConfirmations(10));
    store.dispatch(setSyncServers("https://sync.example"));
    store.dispatch(setEsploraUrl("https://esplora.example"));
  });
  expect(item("settings-engine-awaiting")?.textContent).toBe(
    "Waiting for a restart: Bitcoin Esplora nodes, Sync servers, Monero lock confirmations",
  );
  expect(item("extension-engine-restart")?.className).toContain(
    "MuiButton-contained",
  );
});
