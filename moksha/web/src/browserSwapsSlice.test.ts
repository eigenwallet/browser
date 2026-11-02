import { configureStore } from "@reduxjs/toolkit";
import { SwapDriverKind, SwapDriverPhase } from "gui-shared/models";
import { persistReducer, persistStore, type Storage } from "redux-persist";
import { describe, expect, it } from "vitest";
import browserSwapsReducer, {
  PERSISTED_BROWSER_SWAPS_FIELDS,
  browserWalletChanged,
  selectPreRunStartFlow,
  selectSwapCardIds,
  selectSwapStopsBeforeLock,
  swapCardCollapsed,
  swapCardExpanded,
  swapProgressReceived,
  swapStartStepReceived,
  swapDriverTransitionReceived,
  swapBackupReminderDismissed,
  swapDriversFailed,
  swapDriversRequested,
  swapDriversSucceeded,
  swapSetupViewSaved,
  swapTerminalCardDismissed,
} from "./browserSwapsSlice";
import { resumableSwapsReceived } from "./browserTakerSlice";
import {
  extensionSnapshotReceived,
  type ExtensionSnapshot,
} from "./extensionProtocol";

describe("browserSwapsReducer", () => {
  it("prompts once when a new swap publishes Bitcoin, not during setup or retries", () => {
    let state = browserSwapsReducer(
      undefined,
      swapStartStepReceived({
        flow_id: "flow",
        step: { type: "Run", content: { swap_id: "swap" } },
        answered: false,
      }),
    );
    expect(state.backupReminderVisible).toBe(false);
    const publishing = swapProgressReceived({
      swap_id: "swap",
      event: { type: "BtcLockPublishInflight" },
    });
    state = browserSwapsReducer(state, publishing);
    expect(state.backupReminderVisible).toBe(true);
    state = browserSwapsReducer(state, swapBackupReminderDismissed());
    state = browserSwapsReducer(state, publishing);
    expect(state.backupReminderVisible).toBe(false);
    state = browserSwapsReducer(state, browserWalletChanged());
    expect(state.backupReminderVisible).toBe(false);
    expect(state.backupReminderShownFor).toEqual({});
  });

  it("keeps one reminder across swaps and dismisses it without a queue", () => {
    let state = browserSwapsReducer(undefined, { type: "init" });
    for (const swapId of ["first", "second"]) {
      state = browserSwapsReducer(
        state,
        swapStartStepReceived({
          flow_id: swapId,
          step: { type: "Run", content: { swap_id: swapId } },
          answered: false,
        }),
      );
      state = browserSwapsReducer(
        state,
        swapProgressReceived({
          swap_id: swapId,
          event: { type: "BtcLockPublishInflight" },
        }),
      );
      expect(state.backupReminderVisible).toBe(true);
    }
    state = browserSwapsReducer(state, swapBackupReminderDismissed());
    expect(state.backupReminderVisible).toBe(false);
    for (const swapId of ["first", "second"]) {
      state = browserSwapsReducer(
        state,
        swapProgressReceived({
          swap_id: swapId,
          event: { type: "BtcLockPublishInflight" },
        }),
      );
      expect(state.backupReminderVisible).toBe(false);
    }
    state = browserSwapsReducer(
      state,
      swapStartStepReceived({
        flow_id: "third",
        step: { type: "Run", content: { swap_id: "third" } },
        answered: false,
      }),
    );
    state = browserSwapsReducer(
      state,
      swapProgressReceived({
        swap_id: "third",
        event: { type: "BtcLockPublishInflight" },
      }),
    );
    expect(state.backupReminderVisible).toBe(true);
  });

  it("does not prompt for resumed swaps or unapproved start flows", () => {
    let state = browserSwapsReducer(
      undefined,
      swapProgressReceived({
        swap_id: "resumed",
        event: { type: "BtcLockPublishInflight" },
      }),
    );
    state = browserSwapsReducer(
      state,
      swapStartStepReceived({
        flow_id: "flow",
        step: { type: "Starting", content: { swap_id: "starting" } },
        answered: false,
      }),
    );
    state = browserSwapsReducer(
      state,
      swapProgressReceived({
        swap_id: "starting",
        event: { type: "BtcLockPublishInflight" },
      }),
    );
    expect(state.backupReminderVisible).toBe(false);
    expect(state.backupReminderShownFor).toEqual({});
    expect(PERSISTED_BROWSER_SWAPS_FIELDS).not.toContain(
      "backupReminderVisible",
    );
    expect(PERSISTED_BROWSER_SWAPS_FIELDS).not.toContain(
      "backupReminderShownFor",
    );
  });

  it("releases a failed setup slot while retaining its dismissible error", () => {
    const setupError =
      "Failed to setup swap after retries: Swap rejected: Other party suggested a network fee which is too low compared to our estimate (0.00001000 BTC vs 0.00004000 BTC)";
    let state = browserSwapsReducer(
      undefined,
      swapStartStepReceived({
        flow_id: "failed-flow",
        step: { type: "Starting", content: { swap_id: "failed-swap" } },
        answered: false,
      }),
    );
    state = browserSwapsReducer(
      state,
      swapDriverTransitionReceived({
        swap_id: "failed-swap",
        kind: SwapDriverKind.Start,
        flow_id: "failed-flow",
        transition: { type: "Started" },
      }),
    );

    expect(selectPreRunStartFlow(state)?.swap_id).toBe("failed-swap");

    state = browserSwapsReducer(
      state,
      swapDriverTransitionReceived({
        swap_id: "failed-swap",
        kind: SwapDriverKind.Start,
        flow_id: "failed-flow",
        transition: { type: "Failed", content: { error: setupError } },
      }),
    );

    expect(selectPreRunStartFlow(state)).toBeNull();
    expect(state.startFlows).toEqual({});
    expect(selectSwapCardIds(state)).toEqual(["failed-swap"]);
    expect(state.drivers["failed-swap"].terminal).toEqual({
      type: "Failed",
      content: { error: setupError },
    });

    state = browserSwapsReducer(
      state,
      swapStartStepReceived({
        flow_id: "next-flow",
        step: { type: "Starting", content: { swap_id: "next-swap" } },
        answered: false,
      }),
    );

    expect(selectPreRunStartFlow(state)?.swap_id).toBe("next-swap");
    expect(selectSwapCardIds(state)).toEqual(["failed-swap"]);

    state = browserSwapsReducer(
      state,
      swapTerminalCardDismissed("failed-swap"),
    );

    expect(selectSwapCardIds(state)).toEqual([]);
    expect(state.dismissedCards["failed-swap"]).toEqual({
      type: "failed",
      error: setupError,
    });
  });

  it.each([
    ["before any progress", []],
    [
      "during negotiation",
      [
        {
          type: "SwapSetupInflight" as const,
          content: { btc_lock_amount: 50_000 },
        },
      ],
    ],
  ])("removes a setup cancelled %s", (_, setupEvents) => {
    let state = browserSwapsReducer(
      undefined,
      swapStartStepReceived({
        flow_id: "cancelled-flow",
        step: { type: "Starting", content: { swap_id: "cancelled-swap" } },
        answered: false,
      }),
    );
    for (const event of [
      ...setupEvents,
      {
        type: "Released" as const,
        content: {},
      },
    ]) {
      state = browserSwapsReducer(
        state,
        swapProgressReceived({ swap_id: "cancelled-swap", event }),
      );
    }
    state = browserSwapsReducer(
      state,
      swapDriverTransitionReceived({
        swap_id: "cancelled-swap",
        kind: SwapDriverKind.Start,
        flow_id: "cancelled-flow",
        transition: { type: "Cancelled" },
      }),
    );

    expect(selectPreRunStartFlow(state)).toBeNull();
    expect(selectSwapCardIds(state)).toEqual([]);
    expect(state.progress["cancelled-swap"]).toBeUndefined();
    expect(state.drivers["cancelled-swap"]).toBeUndefined();
  });

  it("keeps the card of a swap cancelled after setup", () => {
    let state = browserSwapsReducer(
      undefined,
      swapProgressReceived({
        swap_id: "locked-swap",
        event: { type: "BtcLockPublishInflight" },
      }),
    );
    state = browserSwapsReducer(
      state,
      swapDriverTransitionReceived({
        swap_id: "locked-swap",
        kind: SwapDriverKind.Start,
        flow_id: "locked-flow",
        transition: { type: "Cancelled" },
      }),
    );

    expect(selectSwapCardIds(state)).toEqual(["locked-swap"]);
    expect(state.drivers["locked-swap"].terminal).toEqual({
      type: "Cancelled",
    });
  });

  it("removes a setup cancelled during the Monero node check", () => {
    let state = browserSwapsReducer(
      undefined,
      swapProgressReceived({
        swap_id: "checking-swap",
        event: { type: "CheckingMoneroNodeConnectivity" },
      }),
    );
    state = browserSwapsReducer(
      state,
      swapProgressReceived({
        swap_id: "checking-swap",
        event: { type: "Released", content: {} },
      }),
    );
    state = browserSwapsReducer(
      state,
      swapDriverTransitionReceived({
        swap_id: "checking-swap",
        kind: SwapDriverKind.Start,
        flow_id: "checking-flow",
        transition: { type: "Cancelled" },
      }),
    );

    expect(selectSwapCardIds(state)).toEqual([]);
    expect(state.progress["checking-swap"]).toBeUndefined();
    expect(state.drivers["checking-swap"]).toBeUndefined();
  });

  it("removes a denied setup and ignores its later completion card", () => {
    let state = browserSwapsReducer(
      undefined,
      swapProgressReceived({
        swap_id: "denied-swap",
        event: {
          type: "SwapSetupInflight",
          content: { btc_lock_amount: 50_000 },
        },
      }),
    );
    state = browserSwapsReducer(
      state,
      swapDriverTransitionReceived({
        swap_id: "denied-swap",
        kind: SwapDriverKind.Start,
        flow_id: "denied-flow",
        transition: { type: "Started" },
      }),
    );
    state = browserSwapsReducer(
      state,
      swapStartStepReceived({
        flow_id: "denied-flow",
        step: {
          type: "Approve",
          content: {
            context: {},
            details: {
              btc_lock_amount: 50_000,
              btc_network_fee: 1_000,
              xmr_receive_amount: 1_000_000_000_000,
              monero_receive_pool: [],
              swap_id: "denied-swap",
              btc_amnesty_amount: 0,
              has_full_refund_signature: true,
              cancel_timelock: 20,
              punish_timelock: 40,
            },
            expiration_ts: 0,
            answer: false,
          },
        },
        answered: true,
      }),
    );

    expect(selectPreRunStartFlow(state)).toBeNull();
    expect(selectSwapCardIds(state)).toEqual([]);
    expect(state.progress["denied-swap"]).toBeUndefined();

    state = browserSwapsReducer(
      state,
      swapDriverTransitionReceived({
        swap_id: "denied-swap",
        kind: SwapDriverKind.Start,
        flow_id: "denied-flow",
        transition: { type: "Completed" },
      }),
    );

    expect(selectSwapCardIds(state)).toEqual([]);
    expect(state.drivers["denied-swap"]).toBeUndefined();
  });

  it("does not accept a registry command completion without its snapshot", () => {
    let state = browserSwapsReducer(undefined, swapDriversRequested("query"));
    state = browserSwapsReducer(state, swapDriversSucceeded("query"));

    expect(state.driversStatus).toEqual({
      type: "failed",
      error:
        "The engine completed the swap-driver query without returning a registry",
    });
  });

  it("keeps the amounts of a resumable swap after the list drops it", () => {
    let state = browserSwapsReducer(
      undefined,
      resumableSwapsReceived([
        {
          type: "Ready",
          content: {
            swap_id: "swap",
            btc_amount: 123_456,
            xmr_amount: 987_654_321_000,
            btc_lock_fee: 1_000,
            cancel_timelock: 12,
            punish_timelock: 6,
            state_name: "btc refund is published",
            updated_at: "2026-10-27 00:00:00.0 +00:00:00",
            warnings: [],
          },
        },
      ]),
    );
    state = browserSwapsReducer(state, resumableSwapsReceived([]));

    expect(state.approvedAmounts.swap).toEqual({
      btc_amount: 123_456,
      xmr_amount: 987_654_321_000,
    });
  });

  it("clears old-wallet drivers and progress on a wallet change", () => {
    let state = browserSwapsReducer(
      undefined,
      swapDriverTransitionReceived({
        swap_id: "old-swap",
        kind: SwapDriverKind.Resume,
        transition: { type: "Started" },
      }),
    );
    expect(state.drivers["old-swap"].phase).toBe(SwapDriverPhase.Running);

    state = browserSwapsReducer(state, browserWalletChanged());

    expect(state.drivers).toEqual({});
    expect(state.progress).toEqual({});
    expect(state.startFlows).toEqual({});
    expect(state.dismissedCards).toEqual({});
    expect(state.driversStatus).toEqual({ type: "idle" });
  });

  it("removes a dismissed terminal card while retaining its failure", () => {
    let state = browserSwapsReducer(
      undefined,
      swapDriverTransitionReceived({
        swap_id: "finished-swap",
        kind: SwapDriverKind.Resume,
        transition: { type: "Failed", content: { error: "maker vanished" } },
      }),
    );
    expect(selectSwapCardIds(state)).toEqual(["finished-swap"]);

    state = browserSwapsReducer(
      state,
      swapTerminalCardDismissed("finished-swap"),
    );

    expect(selectSwapCardIds(state)).toEqual([]);
    expect(state.dismissedCards["finished-swap"]).toEqual({
      type: "failed",
      error: "maker vanished",
    });
  });

  it("shows a card dismissed on a website when a snapshot has its live driver", () => {
    const snapshot = (phase: SwapDriverPhase | null) =>
      extensionSnapshotReceived({
        browserSwaps: {
          drivers: {
            "resumed-swap": {
              kind: SwapDriverKind.Resume,
              phase,
              terminal: null,
            },
          },
        },
      } as unknown as ExtensionSnapshot);
    let state = browserSwapsReducer(
      undefined,
      swapDriverTransitionReceived({
        swap_id: "resumed-swap",
        kind: SwapDriverKind.Resume,
        transition: { type: "Cancelled" },
      }),
    );
    state = browserSwapsReducer(
      state,
      swapTerminalCardDismissed("resumed-swap"),
    );

    state = browserSwapsReducer(state, snapshot(null));
    expect(selectSwapCardIds(state)).toEqual([]);

    state = browserSwapsReducer(state, snapshot(SwapDriverPhase.Running));
    expect(state.dismissedCards).toEqual({});
    expect(selectSwapCardIds(state)).toEqual(["resumed-swap"]);
  });

  it("does not dismiss a live swap and shows a dismissed swap when it resumes", () => {
    let state = browserSwapsReducer(
      undefined,
      swapDriverTransitionReceived({
        swap_id: "resumable-swap",
        kind: SwapDriverKind.Resume,
        transition: { type: "Failed", content: { error: "offline" } },
      }),
    );
    state = browserSwapsReducer(
      state,
      swapTerminalCardDismissed("resumable-swap"),
    );
    state = browserSwapsReducer(
      state,
      swapDriverTransitionReceived({
        swap_id: "resumable-swap",
        kind: SwapDriverKind.Resume,
        transition: { type: "Started" },
      }),
    );

    expect(state.dismissedCards).toEqual({});
    expect(selectSwapCardIds(state)).toEqual(["resumable-swap"]);

    state = browserSwapsReducer(
      state,
      swapTerminalCardDismissed("resumable-swap"),
    );
    expect(selectSwapCardIds(state)).toEqual(["resumable-swap"]);
  });

  it("does not leave a stale driver phase live after the registry rejects", () => {
    let state = browserSwapsReducer(
      undefined,
      swapDriverTransitionReceived({
        swap_id: "swap",
        kind: SwapDriverKind.Resume,
        transition: { type: "Started" },
      }),
    );
    state = browserSwapsReducer(state, swapDriversRequested("query"));
    state = browserSwapsReducer(
      state,
      swapDriversFailed({ request_id: "query", error: "actor stopped" }),
    );

    expect(state.driversStatus).toEqual({
      type: "failed",
      error: "actor stopped",
    });
    expect(state.drivers.swap.phase).toBeNull();
  });

  it("keeps a retrying release live and preserves the protocol state", () => {
    let state = browserSwapsReducer(
      undefined,
      swapProgressReceived({
        swap_id: "retrying-swap",
        event: { type: "BtcLockPublishInflight" },
      }),
    );
    state = browserSwapsReducer(
      state,
      swapProgressReceived({
        swap_id: "retrying-swap",
        event: {
          type: "Released",
          content: { next_auto_resume_at_unix_ms: 43_000 },
        },
      }),
    );
    state = browserSwapsReducer(
      state,
      swapProgressReceived({
        swap_id: "retrying-swap",
        event: {
          type: "Released",
          content: { next_auto_resume_at_unix_ms: 44_000 },
        },
      }),
    );
    state = browserSwapsReducer(
      state,
      swapDriverTransitionReceived({
        swap_id: "retrying-swap",
        kind: SwapDriverKind.Resume,
        transition: { type: "WaitingRetry" },
      }),
    );

    expect(state.progress["retrying-swap"]).toEqual({
      swapId: "retrying-swap",
      curr: {
        type: "Released",
        content: { next_auto_resume_at_unix_ms: 44_000 },
      },
      prev: { type: "BtcLockPublishInflight" },
      quote: null,
    });
    expect(state.drivers["retrying-swap"]).toEqual({
      kind: SwapDriverKind.Resume,
      flow_id: undefined,
      phase: SwapDriverPhase.WaitingRetry,
      terminal: null,
    });
  });

  it("keeps the protocol state while a suspended swap resumes", () => {
    let state = browserSwapsReducer(
      undefined,
      swapProgressReceived({
        swap_id: "resumed-swap",
        event: { type: "XmrLockTxInMempool" } as never,
      }),
    );
    for (const type of ["Released", "Resuming", "Resuming"] as const) {
      state = browserSwapsReducer(
        state,
        swapProgressReceived({
          swap_id: "resumed-swap",
          event: (type === "Released"
            ? { type, content: {} }
            : { type }) as never,
        }),
      );
    }

    expect(state.progress["resumed-swap"].curr.type).toBe("Resuming");
    expect(state.progress["resumed-swap"].prev?.type).toBe(
      "XmrLockTxInMempool",
    );
  });

  it("restores card presentation choices from persisted state", async () => {
    const storage = memoryStorage();
    const first = createPersistedBrowserSwapsStore(storage);
    await waitForBootstrap(first.persistor);

    first.store.dispatch(
      swapDriverTransitionReceived({
        swap_id: "persisted-swap",
        kind: SwapDriverKind.Resume,
        transition: { type: "Completed" },
      }),
    );
    first.store.dispatch(swapTerminalCardDismissed("persisted-swap"));
    first.store.dispatch(swapCardCollapsed("running-swap"));
    await first.persistor.flush();

    const reloaded = createPersistedBrowserSwapsStore(storage);
    await waitForBootstrap(reloaded.persistor);

    expect(reloaded.store.getState().dismissedCards).toEqual({
      "persisted-swap": { type: "hidden" },
    });
    expect(reloaded.store.getState().collapsedCards).toEqual({
      "running-swap": true,
    });
    expect(reloaded.store.getState().drivers).toEqual({});

    reloaded.store.dispatch(swapCardExpanded("running-swap"));
    expect(reloaded.store.getState().collapsedCards).toEqual({});
    reloaded.store.dispatch(swapCardCollapsed("running-swap"));
    reloaded.store.dispatch(browserWalletChanged());
    expect(reloaded.store.getState().dismissedCards).toEqual({
      "persisted-swap": { type: "hidden" },
    });
    expect(reloaded.store.getState().collapsedCards).toEqual({
      "running-swap": true,
    });
  });
});

describe("approved swap amounts", () => {
  const details = {
    btc_lock_amount: 100_000,
    btc_network_fee: 1_000,
    xmr_receive_amount: 2_000_000_000_000,
    monero_receive_pool: [],
    swap_id: "swap-1",
    btc_amnesty_amount: 0,
    has_full_refund_signature: true,
    cancel_timelock: 20,
    punish_timelock: 40,
  };

  it("keeps the approved amounts after the flow moves on to Run", () => {
    let state = browserSwapsReducer(
      undefined,
      swapStartStepReceived({
        flow_id: "flow-1",
        step: {
          type: "Approve",
          content: {
            details,
            context: {},
            expiration_ts: 0,
            answer: undefined,
          },
        },
        answered: false,
      }),
    );

    expect(state.approvedAmounts["swap-1"]).toEqual({
      btc_amount: 100_000,
      xmr_amount: 2_000_000_000_000,
    });
    expect(state.approvedDetails["swap-1"]).toEqual(details);

    state = browserSwapsReducer(
      state,
      swapStartStepReceived({
        flow_id: "flow-1",
        step: { type: "Run", content: { swap_id: "swap-1" } },
        answered: true,
      }),
    );

    expect(state.approvedAmounts["swap-1"]).toEqual({
      btc_amount: 100_000,
      xmr_amount: 2_000_000_000_000,
    });
    expect(state.approvedDetails["swap-1"]).toEqual(details);
  });

  it("drops them when the wallet changes", () => {
    let state = browserSwapsReducer(
      undefined,
      swapStartStepReceived({
        flow_id: "flow-1",
        step: {
          type: "Approve",
          content: {
            details,
            context: {},
            expiration_ts: 0,
            answer: undefined,
          },
        },
        answered: false,
      }),
    );
    state = browserSwapsReducer(state, browserWalletChanged());

    expect(state.approvedAmounts).toEqual({});
    expect(state.approvedDetails).toEqual({});
  });
});

function createPersistedBrowserSwapsStore(storage: Storage) {
  const reducer = persistReducer(
    {
      key: "browser-swaps-test",
      storage,
      whitelist: [...PERSISTED_BROWSER_SWAPS_FIELDS],
    },
    browserSwapsReducer,
  );
  const store = configureStore({
    reducer,
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware({ serializableCheck: false }),
  });
  return { store, persistor: persistStore(store) };
}

async function waitForBootstrap(
  persistor: ReturnType<typeof persistStore>,
): Promise<void> {
  if (persistor.getState().bootstrapped) {
    return;
  }

  await new Promise<void>((resolve) => {
    const unsubscribe = persistor.subscribe(() => {
      if (!persistor.getState().bootstrapped) {
        return;
      }
      unsubscribe();
      resolve();
    });
  });
}

function memoryStorage(): Storage {
  const values: Record<string, string> = {};
  return {
    getItem: async (key) => values[key] ?? null,
    setItem: async (key, value) => {
      values[key] = value;
    },
    removeItem: async (key) => {
      delete values[key];
    },
  };
}

describe("swap setup view", () => {
  const view = {
    seenSwapCardIds: ["running-swap"],
    hiddenGeneration: 1,
    revealed: true,
    offeredGeneration: 1,
  };

  it("keeps the widget bookkeeping for the next mount of the swap page", () => {
    const state = browserSwapsReducer(undefined, swapSetupViewSaved(view));
    expect(state.swapSetupView).toEqual(view);
  });

  it("is not persisted, and a wallet change resets it", () => {
    expect(PERSISTED_BROWSER_SWAPS_FIELDS).not.toContain("swapSetupView");
    const saved = browserSwapsReducer(undefined, swapSetupViewSaved(view));
    const changed = browserSwapsReducer(saved, browserWalletChanged());
    expect(changed.swapSetupView.hiddenGeneration).toBe(0);
    expect(changed.swapSetupView.seenSwapCardIds).toEqual([]);
  });
});

describe("selectSwapStopsBeforeLock", () => {
  const start = browserSwapsReducer(
    undefined,
    swapStartStepReceived({
      flow_id: "flow-1",
      step: { type: "Starting", content: { swap_id: "swap-1" } },
      answered: false,
    }),
  );
  const step = (answer: boolean | undefined) =>
    browserSwapsReducer(
      start,
      swapStartStepReceived({
        flow_id: "flow-1",
        step: {
          type: "Approve",
          content: {
            details: {
              btc_lock_amount: 100_000,
              btc_network_fee: 1_000,
              xmr_receive_amount: 2_000_000_000_000,
              monero_receive_pool: [],
              swap_id: "swap-1",
              btc_amnesty_amount: 0,
              has_full_refund_signature: true,
              cancel_timelock: 20,
              punish_timelock: 40,
            },
            context: {},
            expiration_ts: 0,
            answer,
          },
        },
        answered: answer !== undefined,
      }),
    );

  it("holds from the first step until an answer accepts the offer", () => {
    expect(selectSwapStopsBeforeLock(start, "swap-1")).toBe(true);
    expect(selectSwapStopsBeforeLock(step(undefined), "swap-1")).toBe(true);
    expect(selectSwapStopsBeforeLock(step(true), "swap-1")).toBe(false);
  });

  it.each([
    { type: "CheckingMoneroNodeConnectivity" },
    { type: "SwapSetupInflight", content: { btc_lock_amount: 100_000 } },
  ] as const)("holds through $type, before an answer", (event) => {
    const checked = browserSwapsReducer(
      start,
      swapProgressReceived({ swap_id: "swap-1", event }),
    );
    expect(selectSwapStopsBeforeLock(checked, "swap-1")).toBe(true);
  });

  it("does not hold for an accepted swap, whatever the last event says", () => {
    const accepted = browserSwapsReducer(
      step(true),
      swapProgressReceived({
        swap_id: "swap-1",
        event: { type: "CheckingMoneroNodeConnectivity" },
      }),
    );
    expect(selectSwapStopsBeforeLock(accepted, "swap-1")).toBe(false);
  });

  it("does not hold after the driver owns the swap", () => {
    const running = browserSwapsReducer(
      step(true),
      swapStartStepReceived({
        flow_id: "flow-1",
        step: { type: "Run", content: { swap_id: "swap-1" } },
        answered: true,
      }),
    );
    expect(selectSwapStopsBeforeLock(running, "swap-1")).toBe(false);
  });

  it("does not hold for a swap without a start flow", () => {
    expect(selectSwapStopsBeforeLock(start, "resumed")).toBe(false);
  });
});
