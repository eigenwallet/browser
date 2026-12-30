// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { engineSlice } from "@/state/engineSlice";
import { browserSettingsSlice } from "@/state/browserSettingsSlice";
import { walletSyncSlice } from "@/state/walletSyncSlice";
import { historySlice } from "@/state/historySlice";
import { swapsSlice } from "@/state/swapsSlice";
import {
  releaseNoticeClosed,
  releaseRead,
  releaseSlice,
} from "@/state/releaseSlice";
import engineQueriesReducer from "@/state/engineQueriesSlice";
import { engineEvent } from "@/protocol/engineEvent";
import type { SyncSummary } from "gui-shared/models";
import type { EngineState } from "@/engine-client/useEngine";
import BrowserStatusBar from "./BrowserStatusBar";
import { routeFromHash } from "./routes";

vi.mock("@/state/store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));
vi.mock("@/engine-client/engine", () => ({ resumeSwap: vi.fn() }));

describe("status bar", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/blocks/tip/height")) return new Response("100");
        throw new TypeError("Failed to fetch");
      }),
    );
    vi.stubEnv("VITE_WEBSITE_URL", "https://website.test/");
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  function makeStore() {
    return configureStore({
      reducer: {
        engine: engineSlice.reducer,
        browserSettings: browserSettingsSlice.reducer,
        walletSync: walletSyncSlice.reducer,
        history: historySlice.reducer,
        swaps: swapsSlice.reducer,
        release: releaseSlice.reducer,
        engineQueries: engineQueriesReducer,
      },
    });
  }

  const engine = (walletOpen: boolean): EngineState => ({
    walletOpen,
    activeWalletOperation: null,
    lifecycle: { phase: "ready" },
    run: async () => {},
  });

  const render = (
    store: ReturnType<typeof makeStore>,
    walletOpen: boolean,
    walletScreensEnabled: boolean,
  ) =>
    act(async () => {
      root.render(
        <Provider store={store}>
          <BrowserStatusBar
            engine={engine(walletOpen)}
            walletScreensEnabled={walletScreensEnabled}
            balance="21 sats"
          />
        </Provider>,
      );
    });
  const item = (testId: string) =>
    container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

  it("shows the balance first, and No wallet with the balance disabled until a wallet is open", async () => {
    const store = makeStore();
    await render(store, false, false);
    expect(item("app-status-bar")?.firstElementChild).toBe(
      item("app-wallet-open"),
    );
    expect(item("app-wallet-open")?.textContent).toBe("Wallet: No wallet");
    expect(item("app-wallet-open")?.className).toContain("Mui-disabled");
    expect(item("app-wallet-open")?.hasAttribute("href")).toBe(false);

    await render(store, true, true);
    expect(item("app-wallet-open")?.textContent).toBe("Wallet: 21 sats");
    expect(item("app-wallet-open")?.getAttribute("href")).toBe("#wallet");
    expect(item("app-wallet-open")?.hasAttribute("aria-label")).toBe(false);
    expect(item("app-wallet-open")?.className).not.toContain("Mui-disabled");
  });

  it("links to the extension website while a release is newer, also after the user closed the notice", async () => {
    const store = makeStore();
    await render(store, true, true);
    expect(item("app-status-update")).toBeNull();

    await act(async () =>
      store.dispatch(releaseRead({ version: "1.2.0", newer: false })),
    );
    expect(item("app-status-update")).toBeNull();

    await act(async () =>
      store.dispatch(releaseRead({ version: "1.3.0", newer: true })),
    );
    const link = item("app-status-update") as HTMLAnchorElement;
    expect(link.textContent).toBe("Update available");
    expect(link.title).toBe("Eigenwallet 1.3.0 is available");
    expect(link.href).toBe("https://website.test/");
    expect(link.target).toBe("_blank");
    expect(link.rel).toBe("noopener");
    expect(link.previousElementSibling).toBe(item("app-wallet-open"));

    await act(async () => store.dispatch(releaseNoticeClosed("1.3.0")));
    expect(item("app-status-update")).not.toBeNull();
  });

  it("counts the endpoints that answer, and links each and the engine to its Settings tab", async () => {
    const store = makeStore();
    await render(store, true, true);
    await act(async () => vi.advanceTimersByTimeAsync(1_000));

    const bitcoin = item("app-status-bitcoin")?.textContent ?? "";
    const [reachable, total] = bitcoin.replace("Bitcoin ", "").split("/");
    expect(Number(total)).toBeGreaterThan(0);
    expect(reachable).toBe(total);
    expect(item("app-status-monero")?.textContent).toMatch(/^Monero 0\/[1-9]/);
    expect(item("app-status-monero")?.getAttribute("aria-label")).toMatch(
      /^Monero: 0 of [1-9]\d* nodes reachable$/,
    );
    expect(item("app-status-bitcoin")?.getAttribute("aria-label")).toBe(
      `Bitcoin: ${reachable} of ${total} nodes reachable`,
    );
    for (const link of ["bitcoin", "monero", "sync", "engine"] as const)
      expect(
        routeFromHash(item(`app-status-${link}`)!.getAttribute("href")!),
      ).toEqual({ page: "settings", tab: link });
    expect(item("app-status-engine")?.textContent).toBe("Engine");
    expect(item("app-status-engine")?.getAttribute("aria-label")).toBe(
      "Engine running",
    );
  });

  it("shows the sync state that the engine reports", async () => {
    const store = makeStore();
    await render(store, true, true);
    expect(item("app-status-sync")?.textContent).toContain("Not read yet");

    await act(async () => {
      store.dispatch(
        engineEvent({
          channelName: "SyncSummary",
          event: { type: "NotConfigured" },
        }),
      );
    });
    expect(item("app-status-sync")?.textContent).toBe("SyncNot configured");

    await act(async () => {
      store.dispatch(
        engineEvent({
          channelName: "SyncSummary",
          event: {
            type: "Configured",
            content: { servers: [], rows: [] },
          } as unknown as SyncSummary,
        }),
      );
    });
    expect(item("app-status-sync")?.textContent).toBe("StateSynced");
  });

  it("shows a whitelist refusal as normal only once the engine listed no swap", async () => {
    const store = makeStore();
    await render(store, true, true);
    await act(async () => {
      store.dispatch(
        engineEvent({
          channelName: "SyncSummary",
          event: {
            type: "Configured",
            content: {
              servers: [
                {
                  health: { type: "Healthy" },
                  quota_exceeded: false,
                  whitelist_pending: true,
                },
              ],
              rows: [],
            },
          } as unknown as SyncSummary,
        }),
      );
    });
    expect(item("app-status-sync")?.textContent).toBe("SyncNeeds attention");

    await act(async () => {
      store.dispatch(engineEvent({ channelName: "ResumableSwaps", event: [] }));
      store.dispatch(
        engineEvent({ channelName: "WalletTransactions", event: [] }),
      );
    });
    expect(item("app-status-sync")?.textContent).toBe(
      "SyncWaiting for first swap",
    );
    expect(item("app-status-sync")?.getAttribute("aria-label")).toBe(
      "Sync Waiting for first swap",
    );
  });

  it("shows the open swaps right after the balance, and their list on a press", async () => {
    const store = makeStore();
    await render(store, true, true);
    expect(item("open-swaps-notice")).toBeNull();
    expect(item("app-wallet-open")?.nextElementSibling?.tagName).toBe("DIV");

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
    const notice = item("open-swaps-notice")!;
    expect(item("app-wallet-open")?.nextElementSibling).toBe(notice);
    expect(notice.textContent).toContain("One swap stopped");
    expect(notice.getAttribute("aria-label")).toBe(
      "Open swaps: One swap stopped",
    );

    await act(async () => notice.click());
    const dialog = document.querySelector('[data-testid="open-swaps-dialog"]');
    expect(dialog?.textContent).toContain("Swap saved");
    expect(dialog?.textContent).toContain("Resume");
  });
});
