import { configureStore } from "@reduxjs/toolkit";
import {
  SwapDriverKind,
  SwapDriverPhase,
  SwapSetupErrorKind,
  type TauriSwapProgressEvent,
} from "gui-shared/models";
import { persistReducer, persistStore, type Storage } from "redux-persist";
import { describe, expect, it } from "vitest";
import browserSwapsReducer, {
  PERSISTED_BROWSER_SWAPS_FIELDS,
  browserWalletChanged,
  selectFirstSwapSetupError,
  selectPreRunStartFlow,
  selectStoppedSetups,
  selectSwapCardIds,
  selectSwapStopsBeforeLock,
  swapCardCollapsed,
  swapCardExpanded,
  swapProgressReceived,
  swapStartStepReceived,
  swapDriverTransitionReceived,
  swapBackupReminderDismissed,
  swapDriversFailed,
  swapDriversReceived,
  swapDriversRequested,
  swapDriversSucceeded,
  swapTerminalCardDismissed,
} from "./browserSwapsSlice";
import { resumableSwapsReceived } from "./browserTakerSlice";
import {
  extensionSnapshotReceived,
  type ExtensionSnapshot,
} from "./extensionProtocol";

describe("browserSwapsReducer", () => {
  it("prompts once per new swap that publishes Bitcoin, not for setups, retries or resumed swaps", () => {
    const publish = (swapId: string) =>
      swapProgressReceived({
        swap_id: swapId,
        event: { type: "BtcLockPublishInflight" },
      });
    const run = (swapId: string) =>
      swapStartStepReceived({
        flow_id: swapId,
        step: { type: "Run", content: { swap_id: swapId } },
        answered: false,
      });

    let state = browserSwapsReducer(undefined, publish("resumed"));
    state = browserSwapsReducer(
      state,
      swapStartStepReceived({
        flow_id: "flow",
        step: { type: "Starting", content: { swap_id: "starting" } },
        answered: false,
      }),
    );
    state = browserSwapsReducer(state, publish("starting"));
    expect(state.backupReminderVisible).toBe(false);
    expect(state.backupReminderShownFor).toEqual({});

    for (const swapId of ["first", "second"]) {
      state = browserSwapsReducer(state, run(swapId));
      expect(state.backupReminderVisible).toBe(swapId === "second");
      state = browserSwapsReducer(state, publish(swapId));
      expect(state.backupReminderVisible).toBe(true);
    }
    state = browserSwapsReducer(state, swapBackupReminderDismissed());
    expect(state.backupReminderVisible).toBe(false);
    for (const swapId of ["first", "second"]) {
      state = browserSwapsReducer(state, publish(swapId));
      expect(state.backupReminderVisible).toBe(false);
    }

    state = browserSwapsReducer(state, run("third"));
    state = browserSwapsReducer(state, publish("third"));
    expect(state.backupReminderVisible).toBe(true);

    state = browserSwapsReducer(state, browserWalletChanged());
    expect(state.backupReminderVisible).toBe(false);
    expect(state.backupReminderShownFor).toEqual({});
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
        transition: {
          type: "Failed",
          content: { error: setupError, kind: SwapSetupErrorKind.WalletBusy },
        },
      }),
    );

    expect(selectPreRunStartFlow(state)).toBeNull();
    expect(state.startFlows).toEqual({});
    expect(selectSwapCardIds(state)).toEqual([]);
    expect(selectStoppedSetups(state)).toEqual([
      {
        swapId: "failed-swap",
        error: { kind: SwapSetupErrorKind.WalletBusy, details: setupError },
      },
    ]);
    expect(selectFirstSwapSetupError(state)).toEqual({
      swapId: "failed-swap",
      error: { kind: SwapSetupErrorKind.WalletBusy, details: setupError },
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
    expect(selectSwapCardIds(state)).toEqual([]);
    expect(selectStoppedSetups(state).map(({ swapId }) => swapId)).toEqual([
      "failed-swap",
    ]);

    state = browserSwapsReducer(
      state,
      swapTerminalCardDismissed("failed-swap"),
    );

    expect(selectSwapCardIds(state)).toEqual([]);
    expect(selectStoppedSetups(state)).toEqual([]);
    expect(selectFirstSwapSetupError(state)).toBeNull();
    expect(state.dismissedCards["failed-swap"]).toEqual({
      type: "failed",
      error: setupError,
    });
  });

  it.each<[string, boolean, TauriSwapProgressEvent[], boolean]>([
    ["before any progress", true, [{ type: "Released", content: {} }], false],
    [
      "during negotiation",
      true,
      [
        {
          type: "SwapSetupInflight",
          content: { btc_lock_amount: 50_000 },
        },
        { type: "Released", content: {} },
      ],
      false,
    ],
    [
      "during the Monero node check",
      false,
      [
        { type: "CheckingMoneroNodeConnectivity" },
        { type: "Released", content: {} },
      ],
      false,
    ],
    ["after setup", false, [{ type: "BtcLockPublishInflight" }], true],
  ])("handles a swap cancelled %s", (_, startFlow, events, kept) => {
    let state = browserSwapsReducer(undefined, { type: "init" });
    if (startFlow) {
      state = browserSwapsReducer(
        state,
        swapStartStepReceived({
          flow_id: "cancelled-flow",
          step: { type: "Starting", content: { swap_id: "cancelled-swap" } },
          answered: false,
        }),
      );
    }
    for (const event of events) {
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

    if (kept) {
      expect(selectSwapCardIds(state)).toEqual(["cancelled-swap"]);
      expect(state.drivers["cancelled-swap"].terminal).toEqual({
        type: "Cancelled",
      });
      return;
    }
    expect(selectPreRunStartFlow(state)).toBeNull();
    expect(selectSwapCardIds(state)).toEqual([]);
    expect(state.progress["cancelled-swap"]).toBeUndefined();
    expect(state.drivers["cancelled-swap"]).toBeUndefined();
  });

  it("explains an offer that ran out of time until closed", () => {
    const kind = SwapSetupErrorKind.OfferExpired;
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
    state = browserSwapsReducer(
      state,
      swapDriverTransitionReceived({
        swap_id: "denied-swap",
        kind: SwapDriverKind.Start,
        flow_id: "denied-flow",
        transition: { type: "StoppedBeforeLock", content: { kind } },
      }),
    );
    const shown = { swapId: "denied-swap", error: { kind, details: null } };
    expect(selectFirstSwapSetupError(state)).toEqual(shown);

    state = browserSwapsReducer(
      state,
      swapTerminalCardDismissed("denied-swap"),
    );
    state = browserSwapsReducer(
      state,
      swapDriversReceived([
        {
          swap_id: "denied-swap",
          kind: SwapDriverKind.Start,
          phase: SwapDriverPhase.Running,
        },
      ]),
    );
    const reloaded = {
      ...browserSwapsReducer(undefined, { type: "@@INIT" }),
      dismissedCards: state.dismissedCards,
    };
    state = browserSwapsReducer(
      reloaded,
      extensionSnapshotReceived({
        browserSwaps: {
          drivers: {
            "denied-swap": {
              kind: SwapDriverKind.Start,
              phase: SwapDriverPhase.Running,
              terminal: {
                type: "StoppedBeforeLock",
                content: { kind },
              },
            },
          },
          progress: {},
        },
      } as unknown as ExtensionSnapshot),
    );
    expect(selectFirstSwapSetupError(state)).toBeNull();

    state = browserSwapsReducer(
      state,
      swapDriverTransitionReceived({
        swap_id: "denied-swap",
        kind: SwapDriverKind.Start,
        flow_id: "denied-flow",
        transition: { type: "Completed" },
      }),
    );

    expect(selectFirstSwapSetupError(state)).toBeNull();
    expect(selectSwapCardIds(state)).toEqual([]);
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
          progress: {},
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
        transition: {
          type: "Failed",
          content: { error: "offline", kind: SwapSetupErrorKind.Other },
        },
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

  it("restores card choices after a reload and keeps the backup reminder closed", async () => {
    const storage = memoryStorage();
    const first = createPersistedBrowserSwapsStore(storage);
    await waitForBootstrap(first.persistor);

    first.store.dispatch(
      swapStartStepReceived({
        flow_id: "reminded-swap",
        step: { type: "Run", content: { swap_id: "reminded-swap" } },
        answered: false,
      }),
    );
    first.store.dispatch(
      swapProgressReceived({
        swap_id: "reminded-swap",
        event: { type: "BtcLockPublishInflight" },
      }),
    );
    expect(first.store.getState().backupReminderVisible).toBe(true);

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
    expect(reloaded.store.getState().backupReminderVisible).toBe(false);
    expect(reloaded.store.getState().backupReminderShownFor).toEqual({});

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

  it("keeps the approved amounts after the flow moves on to Run, and drops them on a wallet change", () => {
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

  const accepted = step(true);

  it.each([
    ["the first step", start, "swap-1", true],
    ["an unanswered offer", step(undefined), "swap-1", true],
    ["an accepted offer", accepted, "swap-1", false],
    [
      "the Monero node check, before an answer",
      browserSwapsReducer(
        start,
        swapProgressReceived({
          swap_id: "swap-1",
          event: { type: "CheckingMoneroNodeConnectivity" },
        }),
      ),
      "swap-1",
      true,
    ],
    [
      "a setup, before an answer",
      browserSwapsReducer(
        start,
        swapProgressReceived({
          swap_id: "swap-1",
          event: {
            type: "SwapSetupInflight",
            content: { btc_lock_amount: 100_000 },
          },
        }),
      ),
      "swap-1",
      true,
    ],
    [
      "an accepted swap back at the Monero node check",
      browserSwapsReducer(
        accepted,
        swapProgressReceived({
          swap_id: "swap-1",
          event: { type: "CheckingMoneroNodeConnectivity" },
        }),
      ),
      "swap-1",
      false,
    ],
    [
      "a swap the driver owns",
      browserSwapsReducer(
        accepted,
        swapStartStepReceived({
          flow_id: "flow-1",
          step: { type: "Run", content: { swap_id: "swap-1" } },
          answered: true,
        }),
      ),
      "swap-1",
      false,
    ],
    ["a swap without a start flow", start, "resumed", false],
  ] as const)("holds at %s: %s", (_, state, swapId, holds) => {
    expect(selectSwapStopsBeforeLock(state, swapId)).toBe(holds);
  });
});
