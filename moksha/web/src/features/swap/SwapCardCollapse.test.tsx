// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { combineReducers, configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { SnackbarProvider } from "notistack";
import { configureHost, FeedbackAvailability } from "gui-shared/host";
import {
  p2pReducer,
  ratesReducer,
  rpcReducer,
  settingsReducer,
} from "gui-shared/store";
import {
  SwapDriverKind,
  SwapDriverPhase,
  type TauriSwapProgressEvent,
  SwapSetupErrorKind,
} from "gui-shared/models";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { engineSlice } from "@/state/engineSlice";
import { websitesSlice } from "@/state/websitesSlice";
import { walletReady, walletSlice } from "@/state/walletSlice";
import { swapCardsSlice } from "@/state/swapCardsSlice";
import { withCardRules } from "@/shared/test/testSupport";
import { swapsSlice } from "@/state/swapsSlice";
import engineQueriesReducer from "@/state/engineQueriesSlice";
import { ExtensionActivity } from "@/extension/home/ExtensionActivity";
import { cancelSwap, resumeSwap } from "@/engine-client/engine";
import { browserHost } from "@/app/host";
import type { EngineState } from "@/engine-client/useEngine";
import { browserSettingsSlice } from "@/state/browserSettingsSlice";
import { engineEvent } from "@/protocol/engineEvent";
import { historySlice } from "@/state/historySlice";

vi.mock("@/shared/lib/extensionApi", () => ({
  extensionApi: () => ({ storage: { session: {} } }),
}));
vi.mock("@/state/store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));
vi.mock("@/engine-client/engine", () => ({
  sendCommand: vi.fn(async () => {}),
  cancelSwap: vi.fn(async () => {}),
  resumeSwap: vi.fn(async () => {}),
  requestAutoResume: vi.fn(),
  requestSwapDrivers: vi.fn(),
  refreshResumableSwaps: vi.fn(),
}));

const swapId = "collapsing-swap";
const kind = SwapDriverKind.Resume;
const lockTx: TauriSwapProgressEvent = {
  type: "BtcLockTxInMempool",
  content: { btc_lock_txid: "lock-txid", btc_lock_confirmations: 1 },
};

function createStore() {
  const store = configureStore({
    reducer: withCardRules(
      combineReducers({
        engine: engineSlice.reducer,
        websites: websitesSlice.reducer,
        history: historySlice.reducer,
        wallet: walletSlice.reducer,
        browserSettings: browserSettingsSlice.reducer,
        swaps: swapsSlice.reducer,
        swapCards: swapCardsSlice.reducer,
        engineQueries: engineQueriesReducer,
        rpc: rpcReducer,
        rates: ratesReducer,
        settings: settingsReducer,
        p2p: p2pReducer,
      }),
    ),
  });
  store.dispatch(
    walletReady({
      fingerprint: "preview",
      address: "test",
      network: "testnet",
      peer_id: "test",
    }),
  );
  store.dispatch(
    engineEvent({
      channelName: "ResumableSwaps",
      event: [
        {
          type: "Ready",
          content: {
            swap_id: swapId,
            btc_amount: 100000,
            xmr_amount: 2000000000000,
            btc_lock_fee: 1000,
            cancel_timelock: 20,
            punish_timelock: 40,
            state_name: "btc is locked",
            updated_at: "2026-10-24 09:00:00 UTC",
            warnings: [],
          },
        },
      ],
    }),
  );
  store.dispatch(
    engineEvent({
      channelName: "SwapDrivers",
      event: [{ swap_id: swapId, kind, phase: SwapDriverPhase.Running }],
    }),
  );
  return store;
}

describe("a collapsed swap card", () => {
  let element: HTMLDivElement;
  let root: Root;

  const find = (testId: string) =>
    element.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  const stepper = () => element.querySelector('ol[aria-label="Swap progress"]');
  const shown = (node: Element | null) =>
    node != null && node.closest("[hidden]") == null;
  const click = (testId: string) => act(async () => find(testId)!.click());

  async function renderCard(store: ReturnType<typeof createStore>) {
    const engine = {
      walletOpen: store.getState().wallet.wallet !== null,
      lifecycle: { phase: "ready" as const },
    } as EngineState;
    await act(async () =>
      root.render(
        <Provider store={store}>
          <SnackbarProvider>
            <FeedbackAvailability available={false}>
              <ExtensionActivity engine={engine} />
            </FeedbackAvailability>
          </SnackbarProvider>
        </Provider>,
      ),
    );
  }

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    configureHost(browserHost);
    element = document.createElement("div");
    document.body.append(element);
    root = createRoot(element);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    element.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("keeps the log and suspend buttons working", async () => {
    const store = createStore();
    store.dispatch(
      engineEvent({
        channelName: "SwapProgress",
        event: { swap_id: swapId, event: lockTx },
      }),
    );
    await renderCard(store);

    const logs = find(`swap-logs-${swapId}`)!;
    const suspend = find(`swap-suspend-${swapId}`)!;
    await click(`swap-expand-${swapId}`);
    await click(`swap-collapse-${swapId}`);

    expect(find(`swap-logs-${swapId}`)).toBe(logs);
    expect(find(`swap-suspend-${swapId}`)).toBe(suspend);
    expect(shown(logs)).toBe(true);
    expect(shown(suspend)).toBe(true);

    await click(`swap-suspend-${swapId}`);
    const suspendDialog = document.querySelector('[role="dialog"]')!;
    expect(suspendDialog.textContent).toContain("Suspend running swap?");
    const confirm = [...suspendDialog.querySelectorAll("button")].find(
      (button) => button.textContent === "Suspend",
    )!;
    await act(async () => confirm.click());
    expect(cancelSwap).toHaveBeenCalledWith(swapId, false);

    await click(`swap-logs-${swapId}`);
    for (const testId of [`swap-id-${swapId}`, `swap-details-open-${swapId}`]) {
      expect(
        document.querySelector(`[role="dialog"] [data-testid="${testId}"]`),
      ).not.toBeNull();
    }
  });

  it("starts collapsed, keeps the amounts and the stepper, hides only the pane, and stays open when it mounts again", async () => {
    const store = createStore();
    store.dispatch(
      engineEvent({
        channelName: "SwapProgress",
        event: { swap_id: swapId, event: lockTx },
      }),
    );
    await renderCard(store);

    const pane = find(`swap-pane-${swapId}`)!;
    const amounts = find(`swap-amounts-${swapId}`)!;
    expect(shown(pane)).toBe(false);
    expect(shown(amounts)).toBe(true);
    expect(amounts.textContent).toContain("BTC");
    expect(shown(stepper())).toBe(true);

    await click(`swap-expand-${swapId}`);

    expect(find(`swap-pane-${swapId}`)).toBe(pane);
    expect(shown(pane)).toBe(true);
    expect(store.getState().swapCards.expandedCards).toEqual({
      [swapId]: true,
    });
    await act(async () => root.unmount());
    root = createRoot(element);
    await renderCard(store);
    expect(shown(find(`swap-pane-${swapId}`))).toBe(true);

    await click(`swap-collapse-${swapId}`);

    expect(shown(find(`swap-pane-${swapId}`))).toBe(false);
    expect(store.getState().swapCards.expandedCards).toEqual({});
  });

  it("opens on a click on the bar or on a caption of its stepper, and an open card stays open on such a click", async () => {
    const store = createStore();
    store.dispatch(
      engineEvent({
        channelName: "SwapProgress",
        event: { swap_id: swapId, event: lockTx },
      }),
    );
    await renderCard(store);
    const clickInStepper = (selector: string) =>
      act(async () => stepper()!.querySelector<HTMLElement>(selector)!.click());
    const bar = "li > div";
    const caption = "li > span";

    for (const part of [bar, caption]) {
      expect(shown(find(`swap-pane-${swapId}`))).toBe(false);

      await clickInStepper(part);

      expect(shown(find(`swap-pane-${swapId}`))).toBe(true);
      expect(store.getState().swapCards.expandedCards).toEqual({
        [swapId]: true,
      });

      await clickInStepper(part);

      expect(shown(find(`swap-pane-${swapId}`))).toBe(true);
      await click(`swap-collapse-${swapId}`);
    }
  });

  it("keeps the suspend dialog open with the error of a failed suspend", async () => {
    const store = createStore();
    store.dispatch(
      engineEvent({
        channelName: "SwapProgress",
        event: { swap_id: swapId, event: lockTx },
      }),
    );
    await renderCard(store);
    let refuse!: (error: Error) => void;
    vi.mocked(cancelSwap).mockImplementationOnce(
      () => new Promise((_, reject) => (refuse = reject)),
    );

    await click(`swap-suspend-${swapId}`);
    const confirm = document.querySelector<HTMLButtonElement>(
      `[data-testid="swap-suspend-confirm-${swapId}"]`,
    )!;
    await act(async () => confirm.click());
    expect(confirm.disabled).toBe(true);
    await act(async () => refuse(new Error("The driver did not stop")));

    expect(confirm.disabled).toBe(false);
    expect(
      document.querySelector(`[data-testid="swap-suspend-error-${swapId}"]`)
        ?.textContent,
    ).toBe("The driver did not stop");
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it("keeps a retry notice and its countdown in view", async () => {
    const store = createStore();
    store.dispatch(
      engineEvent({
        channelName: "SwapProgress",
        event: { swap_id: swapId, event: lockTx },
      }),
    );
    store.dispatch(
      engineEvent({
        channelName: "SwapDriverTransition",
        event: {
          swap_id: swapId,
          kind,
          transition: { type: "WaitingRetry" },
        },
      }),
    );
    store.dispatch(
      engineEvent({
        channelName: "SwapProgress",
        event: {
          swap_id: swapId,
          event: {
            type: "Released",
            content: { next_auto_resume_at_unix_ms: Date.now() + 60_000 },
          },
        },
      }),
    );
    await renderCard(store);

    expect(shown(find(`swap-pane-${swapId}`))).toBe(false);
    expect(shown(find("swap-retry-alert"))).toBe(true);
    expect(find("swap-retry-alert")!.textContent).toContain("Retrying in");
    expect(shown(stepper())).toBe(true);

    let refuse!: (error: Error) => void;
    vi.mocked(resumeSwap).mockImplementationOnce(
      () => new Promise((_, reject) => (refuse = reject)),
    );
    await click("swap-retry-alert");
    expect(find("swap-retry-alert")!.textContent).toContain("Resuming now");
    await act(async () => refuse(new Error("The maker is offline")));
    expect(find("swap-retry-error")!.textContent).toBe(
      "Resume failed: The maker is offline",
    );
    let resume!: () => void;
    vi.mocked(resumeSwap).mockImplementationOnce(
      () => new Promise<void>((resolve) => (resume = resolve)),
    );
    await click("swap-retry-alert");
    expect(find("swap-retry-error")).toBeNull();
    await act(async () => resume());
    expect(find("swap-retry-error")).toBeNull();
  });

  it("keeps the notice and the action of a stopped driver in view", async () => {
    const store = createStore();
    store.dispatch(
      engineEvent({
        channelName: "SwapProgress",
        event: { swap_id: swapId, event: lockTx },
      }),
    );
    store.dispatch(
      engineEvent({
        channelName: "SwapDriverTransition",
        event: {
          swap_id: swapId,
          kind,
          transition: {
            type: "Failed",
            content: {
              error: "The node is gone",
              kind: SwapSetupErrorKind.Other,
            },
          },
        },
      }),
    );
    await renderCard(store);

    const notice = [...element.querySelectorAll('[role="alert"]')].find(
      (alert) => alert.textContent?.includes("The node is gone"),
    );
    expect(shown(notice ?? null)).toBe(true);
    expect(shown(find(`swap-pane-${swapId}`))).toBe(false);
    expect(shown(find(`swap-dismiss-${swapId}`))).toBe(true);
    expect(shown(find(`swap-logs-${swapId}`))).toBe(true);
    expect(shown(find(`swap-play-${swapId}`))).toBe(true);
  });

  it("always opens a completed swap and keeps its Done action reachable", async () => {
    const store = createStore();
    store.dispatch(
      engineEvent({
        channelName: "SwapProgress",
        event: {
          swap_id: swapId,
          event: {
            type: "XmrRedeemed",
            content: {
              xmr_redeem_txids: ["redeem-txid"],
              xmr_receive_pool: [],
            },
          },
        },
      }),
    );
    store.dispatch(
      engineEvent({
        channelName: "SwapDriverTransition",
        event: {
          swap_id: swapId,
          kind,
          transition: { type: "Completed" },
        },
      }),
    );
    await renderCard(store);

    expect(find(`swap-expand-${swapId}`)).toBeNull();
    expect(find(`swap-collapse-${swapId}`)).toBeNull();
    expect(find(`swap-amounts-${swapId}`)).toBeNull();
    expect(shown(find(`swap-complete-${swapId}`))).toBe(true);
    expect(find(`swap-complete-${swapId}`)!.textContent).toContain(
      "Redeem transaction",
    );

    expect(shown(find(`swap-logs-${swapId}`))).toBe(true);
    expect(find(`swap-suspend-${swapId}`)).toBeNull();
    expect(find(`swap-play-${swapId}`)).toBeNull();
    expect(shown(find(`swap-dismiss-${swapId}`))).toBe(true);
    await click(`swap-dismiss-${swapId}`);

    expect(find(`swap-card-${swapId}`)).toBeNull();
  });

  it("keeps the pane in view when its error is all that the card has", async () => {
    const store = createStore();
    store.dispatch(engineEvent({ channelName: "SwapDrivers", event: [] }));
    await renderCard(store);

    expect(shown(find(`swap-pane-${swapId}`))).toBe(true);
    expect(find(`swap-pane-${swapId}`)!.textContent).toContain(
      "neither its progress nor a live driver",
    );
  });
});
