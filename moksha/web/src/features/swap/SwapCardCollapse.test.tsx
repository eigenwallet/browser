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
  SwapTransactionKind,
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
import { suspendSwap, resumeSwap, wakeRetry } from "@/engine-client/engine";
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
  cancelSetup: vi.fn(async () => {}),
  cancelSwap: vi.fn(async () => {}),
  suspendSwap: vi.fn(async () => {}),
  resumeSwap: vi.fn(async () => {}),
  wakeRetry: vi.fn(async () => {}),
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
            maker_peer_id: "maker",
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
      event: [
        {
          swap_id: swapId,
          run_id: "run",
          kind,
          phase: SwapDriverPhase.Running,
        },
      ],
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
    expect(suspendSwap).toHaveBeenCalledWith(swapId, false, "run");

    await click(`swap-logs-${swapId}`);
    for (const testId of [`swap-id-${swapId}`, `swap-details-open-${swapId}`]) {
      expect(
        document.querySelector(`[role="dialog"] [data-testid="${testId}"]`),
      ).not.toBeNull();
    }
  });

  it("names the maker of the swap from its wallet record when the resumable list has no entry", async () => {
    const store = createStore();
    store.dispatch(
      engineEvent({
        channelName: "SwapProgress",
        event: { swap_id: swapId, event: lockTx },
      }),
    );
    store.dispatch(engineEvent({ channelName: "ResumableSwaps", event: [] }));
    store.dispatch(
      engineEvent({
        channelName: "WalletTransactions",
        event: [
          {
            txid: "lock-txid",
            received_sats: 0,
            sent_sats: 101_000,
            confirmation: { type: "Unconfirmed", content: {} },
            swap: {
              swap_id: swapId,
              maker_peer_id: "other-maker",
              kind: SwapTransactionKind.BitcoinLock,
              btc_amount: 100_000,
              xmr_amount: 2_000_000_000_000,
              state_name: "btc is locked",
              transactions: [],
              monero_receive_address: "4address",
              states: [],
            },
          },
        ],
      }),
    );
    await renderCard(store);

    await click(`swap-logs-${swapId}`);
    await act(async () =>
      document
        .querySelector<HTMLElement>(
          `[role="dialog"] [data-testid="swap-details-open-${swapId}"]`,
        )!
        .click(),
    );
    expect(document.body.textContent).toContain("/p2p/other-maker");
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

  it.each([false, true])(
    "discards the suspend choice when the run ends (immediate restart %s)",
    async (restart) => {
      const store = createStore();
      let run_id = "";
      const transition = (
        type: "Started" | "WaitingRetry" | "Running" | "Cancelled",
      ) => {
        if (type === "Started") run_id = crypto.randomUUID();
        store.dispatch(
          engineEvent({
            channelName: "SwapDriverTransition",
            event: { swap_id: swapId, kind, run_id, transition: { type } },
          }),
        );
      };
      transition("Started");
      await renderCard(store);
      await click(`swap-suspend-${swapId}`);
      const choice = () =>
        document.querySelector<HTMLInputElement>(
          '[role="dialog"] input[type="checkbox"]',
        );
      await act(async () => choice()!.click());
      await act(async () => {
        transition("WaitingRetry");
      });
      await act(async () => {
        transition("Running");
        store.dispatch(
          engineEvent({
            channelName: "SwapDrivers",
            event: [
              { swap_id: swapId, kind, run_id, phase: SwapDriverPhase.Running },
            ],
          }),
        );
      });
      expect(choice()?.checked).toBe(true);
      await act(async () => {
        transition("Cancelled");
        if (restart) transition("Started");
      });
      expect(choice()).toBeNull();
      if (!restart) {
        expect(find(`swap-play-${swapId}`)).not.toBeNull();
        await act(async () => {
          transition("Started");
        });
      }
      await click(`swap-suspend-${swapId}`);
      expect(choice()?.checked).toBe(false);
      expect(suspendSwap).not.toHaveBeenCalled();
      const confirm = document.querySelector<HTMLButtonElement>(
        `[data-testid="swap-suspend-confirm-${swapId}"]`,
      )!;
      await act(async () => confirm.click());
      expect(suspendSwap).toHaveBeenCalledWith(swapId, false, run_id);
    },
  );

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
    vi.mocked(suspendSwap).mockImplementationOnce(
      () => new Promise((_, reject) => (refuse = reject)),
    );

    await click(`swap-suspend-${swapId}`);
    const confirm = document.querySelector<HTMLButtonElement>(
      `[data-testid="swap-suspend-confirm-${swapId}"]`,
    )!;
    await act(async () => confirm.click());
    expect(confirm.disabled).toBe(true);
    const keep = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ].find((button) => button.textContent === "Keep running")!;
    expect(keep.disabled).toBe(true);
    await act(async () => refuse(new Error("The driver did not stop")));

    expect(confirm.disabled).toBe(false);
    expect(
      document.querySelector(`[data-testid="swap-suspend-error-${swapId}"]`)
        ?.textContent,
    ).toBe("The driver did not stop");
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => keep.click());
    expect(confirm.isConnected).toBe(false);
    expect(document.querySelector('[role="alert"]')).toBeNull();
    await click(`swap-suspend-${swapId}`);
    expect(
      document.querySelector('[role="dialog"]')!.textContent,
    ).not.toContain("The driver did not stop");
  });

  it.each(["before", "same", "after"] as const)(
    "reports a suspend failure around the driver stop (%s)",
    async (order) => {
      const store = createStore();
      await renderCard(store);
      let refuse!: (error: Error) => void;
      vi.mocked(suspendSwap).mockImplementationOnce(
        () => new Promise((_, reject) => (refuse = reject)),
      );
      await click(`swap-suspend-${swapId}`);
      await act(async () =>
        document
          .querySelector<HTMLInputElement>(
            '[role="dialog"] input[type="checkbox"]',
          )!
          .click(),
      );
      const confirm = document.querySelector<HTMLButtonElement>(
        `[data-testid="swap-suspend-confirm-${swapId}"]`,
      )!;
      const failSave = () => refuse(new Error("Could not save auto-resume"));
      await act(async () => confirm.click());
      if (order === "before") {
        await act(async () => failSave());
        expect(
          document.querySelector(`[data-testid="swap-suspend-error-${swapId}"]`)
            ?.textContent,
        ).toBe("Could not save auto-resume");
      }
      await act(async () => {
        store.dispatch(
          engineEvent({
            channelName: "SwapDriverTransition",
            event: {
              swap_id: swapId,
              run_id: "run",
              kind,
              transition: { type: "Stopping" },
            },
          }),
        );
        if (order === "same") failSave();
      });
      expect(confirm.isConnected).toBe(false);
      if (order === "after") await act(async () => failSave());
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(document.querySelector('[role="alert"]')?.textContent).toContain(
        "Could not save auto-resume",
      );
    },
  );

  async function renderRetry(run_id = "run", deadline = Date.now() + 60_000) {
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
          run_id,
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
            content: {
              next_auto_resume_at_unix_ms: deadline,
              retry_id: "first",
            },
          },
        },
      }),
    );
    await renderCard(store);
    return store;
  }

  it("counts down without a manual wake when the retry ID is missing", async () => {
    const store = await renderRetry();
    await act(async () => {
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
    });
    const notice = find("swap-retry-alert")!;
    expect(notice.textContent).toContain("Retrying in");
    expect(notice.textContent).not.toContain("Click");
    expect(notice.getAttribute("role")).not.toBe("button");
    await click("swap-retry-alert");
    expect(wakeRetry).not.toHaveBeenCalled();
    expect(resumeSwap).not.toHaveBeenCalled();
  });

  it.each(["deadline", "registration", "separate", "replay", "equal"] as const)(
    "isolates retry errors without duplicating an outstanding wake (%s)",
    async (change) => {
      const run_id = crypto.randomUUID();
      const deadline = Date.now() + 60_000;
      const store = await renderRetry(run_id, deadline);
      const snapshot = (id?: string) =>
        store.dispatch(
          engineEvent({
            channelName: "SwapDrivers",
            event: !id
              ? []
              : [
                  {
                    swap_id: swapId,
                    kind,
                    run_id: id,
                    phase: SwapDriverPhase.WaitingRetry,
                  },
                ],
          }),
        );
      let refuse!: (error: Error) => void;
      vi.mocked(wakeRetry).mockImplementationOnce(
        () => new Promise((_, reject) => (refuse = reject)),
      );
      await click("swap-retry-alert");
      expect(wakeRetry).toHaveBeenCalledWith(swapId, "first");
      await act(async () => {
        snapshot(run_id);
      });
      await click("swap-retry-alert");
      expect(wakeRetry).toHaveBeenCalledTimes(1);

      if (change === "replay") {
        await act(async () => refuse(new Error("Earlier wake refused")));
        expect(find("swap-retry-error")!.textContent).toBe(
          "Earlier wake refused",
        );
        await act(async () => {
          snapshot();
        });
        expect(find("swap-retry-alert")).toBeNull();
        await act(async () => {
          snapshot(run_id);
        });
      } else {
        const running = () => {
          store.dispatch(
            engineEvent({
              channelName: "SwapDriverTransition",
              event: {
                swap_id: swapId,
                kind,
                run_id,
                transition: { type: "Running" },
              },
            }),
          );
          store.dispatch(
            engineEvent({
              channelName: "SwapProgress",
              event: { swap_id: swapId, event: { type: "Resuming" } },
            }),
          );
        };
        if (change === "separate") {
          await act(async () => running());
          expect(find("swap-retry-alert")).toBeNull();
        }
        await act(async () => {
          if (change === "registration") {
            snapshot(crypto.randomUUID());
            return;
          }
          if (change === "deadline" || change === "equal") running();
          snapshot(run_id);
          store.dispatch(
            engineEvent({
              channelName: "SwapProgress",
              event: {
                swap_id: swapId,
                event: {
                  type: "Released",
                  content: {
                    next_auto_resume_at_unix_ms:
                      change === "equal" ? deadline : deadline + 120_000,
                    retry_id: "next",
                  },
                },
              },
            }),
          );
        });
        await click("swap-retry-alert");
        expect(wakeRetry).toHaveBeenCalledTimes(1);
        await act(async () => refuse(new Error("Earlier wake refused")));
      }
      expect(find("swap-retry-error")).toBeNull();
      expect(document.querySelector('[role="alert"]')?.textContent).toContain(
        "Earlier wake refused",
      );
      expect(find("swap-retry-alert")!.textContent).toContain("Retrying in");
      await click("swap-retry-alert");
      expect(wakeRetry).toHaveBeenCalledTimes(2);
      expect(wakeRetry).toHaveBeenLastCalledWith(
        swapId,
        change === "registration" || change === "replay" ? "first" : "next",
      );
      expect(resumeSwap).not.toHaveBeenCalled();
    },
  );

  it("keeps a retry notice and its countdown in view", async () => {
    await renderRetry();

    expect(shown(find(`swap-pane-${swapId}`))).toBe(false);
    expect(shown(find("swap-retry-alert"))).toBe(true);
    expect(find("swap-retry-alert")!.textContent).toContain("Retrying in");
    expect(shown(stepper())).toBe(true);

    let refuse!: (error: Error) => void;
    vi.mocked(wakeRetry).mockImplementationOnce(
      () => new Promise((_, reject) => (refuse = reject)),
    );
    await click("swap-retry-alert");
    expect(find("swap-retry-alert")!.textContent).toContain("Resuming now");
    await act(async () => refuse(new Error("The maker is offline")));
    expect(find("swap-retry-error")!.textContent).toBe("The maker is offline");
    let resume!: () => void;
    vi.mocked(wakeRetry).mockImplementationOnce(
      () => new Promise<void>((resolve) => (resume = resolve)),
    );
    await click("swap-retry-alert");
    expect(find("swap-retry-error")).toBeNull();
    await act(async () => resume());
    expect(find("swap-retry-error")).toBeNull();

    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it.each(["before", "after"] as const)(
    "reports a storage failure %s Running",
    async (order) => {
      const store = await renderRetry();
      let refuse!: (error: Error) => void;
      const message = "Resume was accepted, but auto-resume could not be saved";
      vi.mocked(wakeRetry).mockImplementationOnce(
        () => new Promise((_, reject) => (refuse = reject)),
      );
      await click("swap-retry-alert");
      if (order === "before") {
        await act(async () => refuse(new Error(message)));
        expect(find("swap-retry-error")!.textContent).toBe(message);
      }
      await act(async () => {
        store.dispatch(
          engineEvent({
            channelName: "SwapDriverTransition",
            event: {
              swap_id: swapId,
              run_id: "run",
              kind,
              transition: { type: "Running" },
            },
          }),
        );
      });
      expect(find("swap-retry-alert")).toBeNull();
      if (order === "after") await act(async () => refuse(new Error(message)));
      const alerts = document.querySelectorAll('[role="alert"]');
      expect(alerts).toHaveLength(1);
      expect(alerts[0].textContent).toContain(message);
    },
  );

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
          run_id: "run",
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
          run_id: "run",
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
