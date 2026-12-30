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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  engineDeathReceived,
  engineSlice,
  engineLoadChanged,
} from "@/state/engineSlice";
import { websitesSlice } from "@/state/websitesSlice";
import { captchaSlice } from "@/state/captchaSlice";
import { makerSlice } from "@/state/makerSlice";
import { swapCardsSlice } from "@/state/swapCardsSlice";
import { swapsSlice } from "@/state/swapsSlice";
import engineQueriesReducer from "@/state/engineQueriesSlice";
import { engineResourcesSlice } from "@/features/diagnostics/engineResourcesSlice";
import { browserSettingsSlice } from "@/state/browserSettingsSlice";
import { walletReady, walletSetupFailed, walletSlice, walletStoreLost } from "@/state/walletSlice";
import { widgetSlice } from "@/state/widgetSlice";
import { historySlice, pastSwapsSlice } from "@/state/historySlice";
import { walletSyncSlice } from "@/state/walletSyncSlice";
import { devAlertsSlice } from "@/state/devAlertsSlice";
import { releaseSlice } from "@/state/releaseSlice";
import { engineEvent } from "@/protocol/engineEvent";
import {
  WalletSetupRoute,
  type WalletSetupStep,
} from "gui-shared/models";
import { retryWalletSetup, startAfterStoreLoss } from "@/engine-client/engine";
import BrowserTakerPage from "./BrowserTakerPage";
import { SETTINGS_TABS, settingsHash } from "./routes";

const SEED = vi.hoisted(
  () =>
    "abandon ability able about above absent absorb abstract absurd abuse access accident",
);

vi.mock("@/extension/prompt/promptWindow", () => ({ PROMPT_WINDOW: false }));
vi.mock("@/state/store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));
vi.mock("@/engine-client/engine", () => ({
  retryWalletSetup: vi.fn(async () => {}),
  startAfterStoreLoss: vi.fn(async () => {}),
  sendCommand: vi.fn(async () => {}),
  reloadEngine: vi.fn(async () => {}),
  closeWallet: vi.fn(async () => {}),
  requestAutoResume: vi.fn(),
  requestSwapDrivers: vi.fn(),
  refreshResumableSwaps: vi.fn(),
  resumeSwap: vi.fn(),
  refreshWalletTransactions: vi.fn(),
  loadOlderPastSwaps: vi.fn(),
  requestBitcoinLockEstimate: vi.fn(),
  resolveSetup: vi.fn(async () => {}),
  getSetupSeed: vi.fn(async () => SEED),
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
      engineResources: engineResourcesSlice.reducer,
      rpc: rpcReducer,
      rates: ratesReducer,
      settings: settingsReducer,
      p2p: p2pReducer,
    },
  });
}

let unmount = () => {};

async function render(
  hash: string,
  load: Parameters<typeof engineLoadChanged>[0] = { phase: "ready" },
  setup?: WalletSetupStep | null,
) {
  window.history.replaceState(null, "", `/${hash}`);
  const store = makeStore();
  store.dispatch(engineLoadChanged(load));
  if (setup === undefined)
    store.dispatch(
      walletReady({
        fingerprint: "wallet-a",
        address: "bcrt1qreceive",
        network: "testnet",
        peer_id: "peer",
      }),
    );
  else if (setup !== null)
    store.dispatch(
      engineEvent({
        channelName: "WalletSetup",
        event: { request_id: "setup", step: setup, answered: false },
      }),
    );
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
  return store;
}

const main = () => document.querySelector("main")!;
const inMain = (id: string) =>
  main().querySelector(`[data-testid="${id}"]`) !== null;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise(() => {})),
  );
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
  window.history.replaceState(null, "", "/");
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it.each([
  [
    "#settings/bitcoin",
    ["esplora-url", "esplora-url-add", "esplora-url-remove", "esplora-url-row-url"],
  ],
  [
    "#settings/monero",
    ["xmr-node", "xmr-node-add", "xmr-node-remove", "xmr-node-row-url"],
  ],
  ["#settings/sync", ["sync-server-urls", "sync-server-urls-add"]],
  ["#settings/swap", ["on-chain-backup"]],
  [
    "#settings/wallet",
    [
      "wallet-sync",
      "wallet-fast-sync",
      "wallet-backup-download",
      "extension-engine-close",
    ],
  ],
  ["#settings/engine", ["extension-engine-restart", "app-diagnostics-open"]],
])("shows on %s what the e2e steps use there", async (hash, ids) => {
  await render(hash);
  expect(window.location.hash).toBe(hash);
  expect(ids.filter((id) => !inMain(id))).toEqual([]);
});

it("shows on the Swap tab the id that the e2e steps wait for", async () => {
  await render("");
  expect(inMain("extension-dashboard")).toBe(true);
  expect(inMain("extension-connection-notch")).toBe(false);
});

it("restarts the engine only from the Engine tab", async () => {
  const others = SETTINGS_TABS.filter(
    ({ tab }) => tab !== "engine" && tab !== "sites",
  );
  for (const { tab } of others) {
    await render(settingsHash(tab));
    expect(inMain("extension-engine-restart")).toBe(false);
    expect(inMain("app-diagnostics-open")).toBe(false);
    await act(async () => unmount());
  }
});

it("shows the Bitcoin balance that the e2e steps read in the status bar on Settings", async () => {
  await render("#settings/wallet");
  const balances = document.querySelectorAll('[data-testid="bitcoin-balance"]');
  expect(balances).toHaveLength(1);
  expect(
    document
      .querySelector('[data-testid="app-status-bar"]')
      ?.contains(balances[0]),
  ).toBe(true);
});

it("shows the receive address on the Wallet tab, where the e2e steps read it", async () => {
  await render("#wallet");
  const address = main().querySelector('[data-testid="receive-address"]');
  expect(address?.textContent).toContain("bcrt1qreceive");
});

it.each([
  { phase: "downloading" as const },
  { phase: "starting" as const },
])("shows the empty window while the engine is %o", async (load) => {
  await render("#history", load);
  const count = (id: string) =>
    document.querySelectorAll(`[data-testid="${id}"]`).length;
  expect(["app-desk", "browser-app", "app-home"].map(count)).toEqual([1, 1, 1]);
  const window = document.querySelector('[data-testid="browser-app"]')!;
  expect(
    [...window.children].map(
      (child) => child.getAttribute("data-testid") ?? child.tagName,
    ),
  ).toEqual([
    "HEADER",
    "app-starting-tab-row",
    "app-starting-page",
    "app-starting-status-bar",
  ]);
  expect(
    ["app-tab-row", "app-status-bar", "content-frame"].map(count),
  ).toEqual([0, 0, 0]);
  expect(document.querySelector("main, [role=tab], button")).toBeNull();
  expect(document.body.textContent).toBe(
    `v${import.meta.env.VITE_MOKSHA_VERSION}Eigenwallet`,
  );
});

it("shows the window, its header and the name once when the engine is ready", async () => {
  await render("#history");
  const count = (id: string) =>
    document.querySelectorAll(`[data-testid="${id}"]`).length;
  expect(
    ["app-desk", "browser-app", "app-home", "app-tab-row", "app-status-bar"].map(
      count,
    ),
  ).toEqual([1, 1, 1, 1, 1]);
});

it.each([
  ["starts", { phase: "starting" as const }, false],
  ["stopped before it was ready", { phase: "starting" as const }, true],
  ["runs", { phase: "ready" as const }, false],
])(
  "has the e2e ready signal only in the running shell: the engine %s",
  async (_, load, died) => {
    const store = await render("", load);
    if (died)
      await act(async () =>
        store.dispatch(engineDeathReceived({ reason: "RuntimeError" })),
      );
    expect(
      document.querySelectorAll('[data-testid="browser-app"]'),
    ).toHaveLength(1);
    expect(
      document.querySelectorAll('[data-testid="app-status-bar"]'),
    ).toHaveLength(load.phase === "ready" ? 1 : 0);
  },
);

it("shows the open swaps in the status bar and not in the header", async () => {
  const store = await render("");
  await act(async () => {
    store.dispatch(
      engineEvent({
        channelName: "ResumableSwaps",
        event: [
          {
            type: "Ready",
            content: {
              swap_id: "saved-swap",
              btc_amount: 100_000,
              xmr_amount: 2_000_000_000_000,
              maker_peer_id: "maker",
              btc_lock_fee: 1_000,
              cancel_timelock: 72,
              punish_timelock: 144,
              state_name: "btc is locked",
              updated_at: "2026-12-03 09:00:00 UTC",
              warnings: [],
            },
          },
        ],
      }),
    );
  });
  const notices = document.querySelectorAll('[data-testid="open-swaps-notice"]');
  expect(notices).toHaveLength(1);
  expect(
    document.querySelector('[data-testid="app-status-bar"]')?.contains(notices[0]),
  ).toBe(true);
  expect(document.querySelector("header")?.contains(notices[0])).toBe(false);
});

describe("the wallet setup", () => {
  const item = (id: string) =>
    document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const click = (id: string) => act(async () => item(id)!.click());
  const scrollTo = HTMLElement.prototype.scrollTo;
  beforeEach(() => {
    HTMLElement.prototype.scrollTo = vi.fn();
  });
  afterEach(() => {
    HTMLElement.prototype.scrollTo = scrollTo;
  });
  const type = (text: string) =>
    act(async () => {
      const input = item("setup-seed-input") as HTMLTextAreaElement;
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

  it("offers a retry only until the owner confirms wallet data loss", async () => {
    const store = await render("", { phase: "ready" }, null);
    await act(async () => {
      store.dispatch(walletSetupFailed("The wallet store was lost"));
    });
    expect(item("wallet-setup-retry")).not.toBeNull();
    await click("wallet-setup-retry");
    expect(retryWalletSetup).toHaveBeenCalledWith();
    await act(async () => {
      store.dispatch(walletStoreLost());
      store.dispatch(walletSetupFailed("Storage read failed"));
    });
    expect(item("wallet-setup-retry")).toBeNull();
    expect(item("wallet-setup-error")?.textContent).toContain("Wallet data lost");
    expect(item("wallet-setup-error")?.querySelector("details")?.open).toBe(false);
    expect(item("wallet-setup-widget")).toBeNull();
    expect(item("wallet-setup-error")?.textContent).toContain("backup");
    expect(item("wallet-setup-error")?.contains(item("wallet-store-reset"))).toBe(true);
    expect(item("wallet-setup-error")?.querySelector("details")?.textContent).toContain("Storage read failed");
    await click("app-settings-open");
    expect(item("app-setup-layer")?.hidden).toBe(true);
    await click("app-page-back");
    expect(item("app-setup-layer")?.hidden).toBe(false);
    expect(item("wallet-setup-retry")).toBeNull();
    await click("wallet-store-reset");
    expect(startAfterStoreLoss).toHaveBeenCalledOnce();
  });

  it("takes the content area under the tab row, with Settings and the status bar usable", async () => {
    await render("", { phase: "ready" }, {
      type: "ChooseSeed",
      content: { wallets: [] },
    });
    const layer = item("app-setup-layer")!;
    expect(layer.tagName).toBe("MAIN");
    expect(layer.contains(item("setup-screen-choices"))).toBe(true);
    expect(item("content-frame")).toBeNull();
    expect(layer.parentElement?.previousElementSibling).toBe(
      item("app-tab-row"),
    );
    expect(layer.parentElement?.nextElementSibling).toBe(
      item("app-status-bar"),
    );
    expect(item("app-tab-wallet")?.getAttribute("aria-selected")).toBe("true");
    expect(window.location.hash).toBe("#wallet");
    expect(
      [...document.querySelectorAll("h1")].map((h1) => h1.textContent),
    ).toEqual(["Wallet"]);
    for (const tab of ["swap", "history", "transactions"])
      expect(item(`app-tab-${tab}`)?.className).toContain("Mui-disabled");
    expect(item("app-settings-open")).not.toHaveProperty("disabled", true);
    expect(
      item("setup-screen-choices")
        ?.querySelector("footer")
        ?.contains(item("setup-route-continue")),
    ).toBe(true);
  });

  it("keeps the step and the typed phrase while Settings shows", async () => {
    await render("", { phase: "ready" }, {
      type: "SeedDetails",
      content: { route: WalletSetupRoute.Existing, wallets: [] },
    });
    await type("abandon ability able");

    await click("app-settings-open");
    expect(window.location.hash).toBe("#settings/appearance");
    expect(main().getAttribute("data-testid")).toBe("app-page-settings");
    expect(item("app-setup-layer")?.hidden).toBe(true);

    await click("app-page-back");
    expect(item("app-setup-layer")?.hidden).toBe(false);
    expect(
      (item("setup-seed-input") as HTMLTextAreaElement).value,
    ).toBe("abandon ability able");
  });

  it("keeps the words of a new seed out of the page while Settings shows", async () => {
    await render("", { phase: "ready" }, {
      type: "BackupSeed",
      content: { first_wallet_setup: true },
    });
    expect(item("seed-words")?.textContent).toContain("absurd");

    await click("app-settings-open");
    expect(item("seed-words")).toBeNull();
    expect(document.body.textContent).not.toContain("absurd");

    await click("app-page-back");
    expect(item("seed-words")?.textContent).toContain("absurd");
  });
});

it.each(["#settings/wallet", "#history", "#wallet"])(
  "shows the reload action on %s if the background stops",
  async (hash) => {
    const store = await render(hash);
    await act(async () =>
      store.dispatch(
        engineDeathReceived({ reason: "The engine failed" }),
      ),
    );
    expect(
      document.querySelectorAll('[data-testid="engine-died-reload"]'),
    ).toHaveLength(1);
    expect(
      document.querySelector('[data-testid="engine-died-dialog"]')?.textContent,
    ).toContain("The engine failed");
  },
);

it.each(["starting", "ready"] as const)(
  "offers a tab reload when the wallet connection is lost while %s",
  async (phase) => {
    const store = await render("#settings/wallet", { phase });
    await act(async () =>
      store.dispatch(
        engineDeathReceived({ reason: "Port closed", connectionLost: true }),
      ),
    );
    expect(main().textContent).toContain("Connection lost");
    expect(main().textContent).toContain("Port closed");
    expect(main().querySelector("img")).toBeNull();
    expect(main().querySelector('[data-testid="engine-died-reload"]')?.textContent).toContain("Reload tab");
    expect(main().textContent).not.toContain("The engine stopped");
    expect(main().textContent).not.toContain("Engine crashes");
    expect(inMain("engine-died-reload")).toBe(true);
    for (const id of ["engine-died-recovery", "engine-died-ignore", "bitcoin-balance"])
      expect(document.querySelector(`[data-testid="${id}"]`)).toBeNull();
  },
);
