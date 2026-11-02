// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { configureStore } from "@reduxjs/toolkit";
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
} from "gui-shared/models";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import browserTakerReducer, {
  resumableSwapsReceived,
  walletReady,
} from "./browserTakerSlice";
import browserSwapsReducer, {
  swapDriversReceived,
  swapDriverTransitionReceived,
  swapProgressReceived,
} from "./browserSwapsSlice";
import { ExtensionActivity } from "./BrowserTakerPage";
import { cancelSwap } from "./engine";
import { openExtensionWallet } from "./extensionTransport";
import { browserHost } from "./host";
import type { EngineState } from "./useEngine";

vi.mock("./extensionApi", () => ({ extensionApi: () => ({}) }));
vi.mock("./store", async () => ({
  useBrowserSelector: (await import("react-redux")).useSelector,
}));
vi.mock("./engine", () => ({
  sendCommand: vi.fn(async () => {}),
  cancelSwap: vi.fn(async () => {}),
  resumeSwap: vi.fn(async () => {}),
  requestAutoResume: vi.fn(),
  requestSwapDrivers: vi.fn(),
  refreshResumableSwaps: vi.fn(),
  logSource: () => () => {},
}));
const site = vi.hoisted(() => ({ usesExtension: false }));
vi.mock("./extensionTransport", () => ({
  get usesExtension() {
    return site.usesExtension;
  },
  openExtensionWallet: vi.fn(),
  subscribeExtensionOpenFailure: () => () => {},
}));

const swapId = "collapsing-swap";
const kind = SwapDriverKind.Resume;
const lockTx: TauriSwapProgressEvent = {
  type: "BtcLockTxInMempool",
  content: { btc_lock_txid: "lock-txid", btc_lock_confirmations: 1 },
};

function createStore() {
  const store = configureStore({
    reducer: {
      browserTaker: browserTakerReducer,
      browserSwaps: browserSwapsReducer,
      rpc: rpcReducer,
      rates: ratesReducer,
      settings: settingsReducer,
      p2p: p2pReducer,
    },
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
    resumableSwapsReceived([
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
    ]),
  );
  store.dispatch(
    swapDriversReceived([
      { swap_id: swapId, kind, phase: SwapDriverPhase.Running },
    ]),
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
      wallet: store.getState().browserTaker.wallet,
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
    configureHost(browserHost);
    element = document.createElement("div");
    document.body.append(element);
    root = createRoot(element);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    element.remove();
    site.usesExtension = false;
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("keeps the log and suspend buttons working", async () => {
    const store = createStore();
    store.dispatch(swapProgressReceived({ swap_id: swapId, event: lockTx }));
    await renderCard(store);

    const logs = find(`swap-logs-${swapId}`)!;
    const suspend = find(`swap-suspend-${swapId}`)!;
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
    expect(document.body.textContent).toContain(`Logs of swap ${swapId}`);
  });

  it("keeps a website's log button, which opens the extension", async () => {
    site.usesExtension = true;
    const store = createStore();
    store.dispatch(swapProgressReceived({ swap_id: swapId, event: lockTx }));
    await renderCard(store);
    await click(`swap-collapse-${swapId}`);

    expect(find(`swap-logs-${swapId}`)!.getAttribute("aria-label")).toBe(
      "View logs in the extension",
    );
    await click(`swap-logs-${swapId}`);

    expect(openExtensionWallet).toHaveBeenCalledOnce();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("keeps the amounts and the stepper, and hides only the pane", async () => {
    const store = createStore();
    store.dispatch(swapProgressReceived({ swap_id: swapId, event: lockTx }));
    await renderCard(store);

    const pane = find(`swap-pane-${swapId}`)!;
    const amounts = find(`swap-amounts-${swapId}`)!;
    expect(shown(pane)).toBe(true);
    expect(getComputedStyle(amounts.parentElement!).minHeight).toBe("12rem");

    await click(`swap-collapse-${swapId}`);

    expect(shown(pane)).toBe(false);
    expect(shown(amounts)).toBe(true);
    expect(amounts.textContent).toContain("BTC");
    expect(shown(stepper())).toBe(true);
    expect(getComputedStyle(amounts.parentElement!).minHeight).toBe("auto");

    await click(`swap-expand-${swapId}`);

    expect(find(`swap-pane-${swapId}`)).toBe(pane);
    expect(shown(pane)).toBe(true);
    expect(getComputedStyle(amounts.parentElement!).minHeight).toBe("12rem");
  });

  it("keeps a retry notice and its countdown in view", async () => {
    const store = createStore();
    store.dispatch(swapProgressReceived({ swap_id: swapId, event: lockTx }));
    store.dispatch(
      swapDriverTransitionReceived({
        swap_id: swapId,
        kind,
        transition: { type: "WaitingRetry" },
      }),
    );
    store.dispatch(
      swapProgressReceived({
        swap_id: swapId,
        event: {
          type: "Released",
          content: { next_auto_resume_at_unix_ms: Date.now() + 60_000 },
        },
      }),
    );
    await renderCard(store);
    await click(`swap-collapse-${swapId}`);

    expect(shown(find(`swap-pane-${swapId}`))).toBe(false);
    expect(shown(find("swap-retry-alert"))).toBe(true);
    expect(find("swap-retry-alert")!.textContent).toContain("Retrying in");
    expect(shown(stepper())).toBe(true);
  });

  it("keeps the notice and the action of a stopped driver in view", async () => {
    const store = createStore();
    store.dispatch(swapProgressReceived({ swap_id: swapId, event: lockTx }));
    store.dispatch(
      swapDriverTransitionReceived({
        swap_id: swapId,
        kind,
        transition: { type: "Failed", content: { error: "The node is gone" } },
      }),
    );
    await renderCard(store);
    await click(`swap-collapse-${swapId}`);

    const notice = [...element.querySelectorAll('[role="alert"]')].find(
      (alert) => alert.textContent?.includes("The node is gone"),
    );
    expect(shown(notice ?? null)).toBe(true);
    expect(shown(find(`swap-pane-${swapId}`))).toBe(false);
    expect(shown(find(`swap-dismiss-${swapId}`))).toBe(true);
    expect(shown(find(`swap-logs-${swapId}`))).toBe(true);
    expect(shown(find(`swap-play-${swapId}`))).toBe(true);
  });

  it("keeps the Done action of a finished swap reachable", async () => {
    const store = createStore();
    store.dispatch(
      swapProgressReceived({
        swap_id: swapId,
        event: {
          type: "XmrRedeemed",
          content: { xmr_redeem_txids: ["redeem-txid"], xmr_receive_pool: [] },
        },
      }),
    );
    store.dispatch(
      swapDriverTransitionReceived({
        swap_id: swapId,
        kind,
        transition: { type: "Completed" },
      }),
    );
    await renderCard(store);
    await click(`swap-collapse-${swapId}`);

    expect(shown(find(`swap-logs-${swapId}`))).toBe(true);
    expect(find(`swap-suspend-${swapId}`)).toBeNull();
    expect(find(`swap-play-${swapId}`)).toBeNull();
    expect(shown(find(`swap-dismiss-${swapId}`))).toBe(true);
    await click(`swap-dismiss-${swapId}`);

    expect(find(`swap-card-${swapId}`)).toBeNull();
  });

  it("keeps the pane in view when its error is all that the card has", async () => {
    const store = createStore();
    store.dispatch(swapDriversReceived([]));
    await renderCard(store);
    await click(`swap-collapse-${swapId}`);

    expect(shown(find(`swap-pane-${swapId}`))).toBe(true);
    expect(find(`swap-pane-${swapId}`)!.textContent).toContain(
      "neither its progress nor a live driver",
    );
  });
});
