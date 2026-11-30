// @vitest-environment jsdom
import { configureStore } from "@reduxjs/toolkit";
import {
  SwapDriverKind,
  SwapDriverPhase,
  SwapSetupErrorKind,
  type SwapDriverTransition,
  type SwapStartRequest,
  type TauriSwapProgressEvent,
  type TauriSwapProgressEventWrapper,
} from "gui-shared/models";
import { persistReducer, persistStore, type Storage } from "redux-persist";
import { beforeEach, describe, expect, it } from "vitest";
import { engineEvent } from "@/protocol/engineEvent";
import { walletUiStateReceived } from "@/protocol/walletUiProtocol";
import {
  swapCardsSlice,
  PERSISTED_SWAP_CARDS_FIELDS,
  selectFirstSwapSetupError,
  selectStoppedSetups,
  selectSwapCardIds,
  swapBackupReminderDismissed,
  swapBackupReminderShown,
  swapSetupHidden,
  swapSetupRevealed,
  newSwapOffered,
  swapTerminalCardDismissed,
  swapTerminalCardRecorded,
  websiteStartHeld,
} from "./swapCardsSlice";
import {
  extensionSnapshot,
  extensionSnapshotReceived,
  type ExtensionSnapshot,
} from "./extensionProtocol";
import { store } from "./store";
import {
  browserWalletChanged,
  swapsSlice,
  type TerminalSwapDriverTransition,
} from "./swapsSlice";

const progress = (event: TauriSwapProgressEventWrapper) =>
  engineEvent({ channelName: "SwapProgress", event });
const startStep = (event: SwapStartRequest) =>
  engineEvent({ channelName: "SwapStart", event });
const transition = (event: SwapDriverTransition) =>
  engineEvent({ channelName: "SwapDriverTransition", event });

function dismiss(swapId: string) {
  const terminal = store.getState().swaps.drivers[swapId].terminal;
  if (terminal === null) throw new Error(`${swapId} has not ended`);
  store.dispatch(swapTerminalCardDismissed(swapId));
}

beforeEach(() => {
  store.dispatch(browserWalletChanged());
});

describe("swapCardsSlice", () => {
  it("prompts once per new swap that publishes Bitcoin, not for setups, retries or resumed swaps", () => {
    const publish = (swapId: string) =>
      store.dispatch(
        progress({
          swap_id: swapId,
          event: { type: "BtcLockPublishInflight" },
        }),
      );
    const run = (swapId: string) =>
      store.dispatch(
        startStep({
          flow_id: swapId,
          step: { type: "Run", content: { swap_id: swapId } },
          answered: false,
        }),
      );
    const cards = () => store.getState().swapCards;

    publish("resumed");
    store.dispatch(
      startStep({
        flow_id: "flow",
        step: { type: "Starting", content: { swap_id: "starting" } },
        answered: false,
      }),
    );
    publish("starting");
    expect(cards().backupReminderVisible).toBe(false);
    expect(cards().backupReminderShownFor).toEqual({});

    for (const swapId of ["first", "second"]) {
      run(swapId);
      expect(cards().backupReminderVisible).toBe(swapId === "second");
      publish(swapId);
      expect(cards().backupReminderVisible).toBe(true);
    }
    store.dispatch(swapBackupReminderDismissed());
    expect(cards().backupReminderVisible).toBe(false);
    for (const swapId of ["first", "second"]) {
      publish(swapId);
      expect(cards().backupReminderVisible).toBe(false);
    }

    run("third");
    publish("third");
    expect(cards().backupReminderVisible).toBe(true);

    store.dispatch(browserWalletChanged());
    expect(cards().backupReminderVisible).toBe(false);
    expect(cards().backupReminderShownFor).toEqual({});
  });

  it("releases a failed setup slot while retaining its dismissible error", () => {
    const setupError =
      "Failed to setup swap after retries: Swap rejected: Other party suggested a network fee which is too low compared to our estimate (0.00001000 BTC vs 0.00004000 BTC)";
    store.dispatch(
      startStep({
        flow_id: "failed-flow",
        step: { type: "Starting", content: { swap_id: "failed-swap" } },
        answered: false,
      }),
    );
    store.dispatch(
      transition({
        swap_id: "failed-swap",
        kind: SwapDriverKind.Start,
        flow_id: "failed-flow",
        transition: { type: "Started" },
      }),
    );
    store.dispatch(
      transition({
        swap_id: "failed-swap",
        kind: SwapDriverKind.Start,
        flow_id: "failed-flow",
        transition: {
          type: "Failed",
          content: { error: setupError, kind: SwapSetupErrorKind.WalletBusy },
        },
      }),
    );

    const stopped = {
      swapId: "failed-swap",
      error: { kind: SwapSetupErrorKind.WalletBusy, details: setupError },
    };
    expect(selectSwapCardIds(store.getState())).toEqual([]);
    expect(selectStoppedSetups(store.getState())).toEqual([stopped]);
    expect(selectFirstSwapSetupError(store.getState())).toEqual(stopped);

    store.dispatch(
      startStep({
        flow_id: "next-flow",
        step: { type: "Starting", content: { swap_id: "next-swap" } },
        answered: false,
      }),
    );
    expect(selectSwapCardIds(store.getState())).toEqual([]);
    expect(selectStoppedSetups(store.getState())).toEqual([stopped]);

    dismiss("failed-swap");

    expect(selectSwapCardIds(store.getState())).toEqual([]);
    expect(selectStoppedSetups(store.getState())).toEqual([]);
    expect(selectFirstSwapSetupError(store.getState())).toBeNull();
    expect(store.getState().swapCards.dismissedCards["failed-swap"]).toEqual({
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
  ])("handles a swap cancelled %s", (name, startFlow, events, kept) => {
    const swapId = `cancelled ${name}`;
    if (startFlow) {
      store.dispatch(
        startStep({
          flow_id: "cancelled-flow",
          step: { type: "Starting", content: { swap_id: swapId } },
          answered: false,
        }),
      );
    }
    for (const event of events) {
      store.dispatch(progress({ swap_id: swapId, event }));
    }
    store.dispatch(
      transition({
        swap_id: swapId,
        kind: SwapDriverKind.Start,
        flow_id: "cancelled-flow",
        transition: { type: "Cancelled" },
      }),
    );

    const state = store.getState();
    if (kept) {
      expect(selectSwapCardIds(state)).toEqual([swapId]);
      expect(state.swaps.drivers[swapId].terminal).toEqual({
        type: "Cancelled",
      });
      return;
    }
    expect(selectSwapCardIds(state)).toEqual([]);
    expect(state.swaps.progress[swapId]).toBeUndefined();
    expect(state.swaps.drivers[swapId]).toBeUndefined();
    expect(state.swapCards.dismissedCards[swapId]).toEqual({
      type: "hidden",
    });
  });

  it("explains an offer that ran out of time until closed", () => {
    const kind = SwapSetupErrorKind.OfferExpired;
    store.dispatch(
      progress({
        swap_id: "denied-swap",
        event: {
          type: "SwapSetupInflight",
          content: { btc_lock_amount: 50_000 },
        },
      }),
    );
    store.dispatch(
      transition({
        swap_id: "denied-swap",
        kind: SwapDriverKind.Start,
        flow_id: "denied-flow",
        transition: { type: "Started" },
      }),
    );
    store.dispatch(
      startStep({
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
    store.dispatch(
      transition({
        swap_id: "denied-swap",
        kind: SwapDriverKind.Start,
        flow_id: "denied-flow",
        transition: { type: "StoppedBeforeLock", content: { kind } },
      }),
    );
    expect(selectFirstSwapSetupError(store.getState())).toEqual({
      swapId: "denied-swap",
      error: { kind, details: null },
    });

    dismiss("denied-swap");
    store.dispatch(
      engineEvent({
        channelName: "SwapDrivers",
        event: [
          {
            swap_id: "denied-swap",
            kind: SwapDriverKind.Start,
            phase: SwapDriverPhase.Running,
          },
        ],
      }),
    );
    expect(selectFirstSwapSetupError(store.getState())).toBeNull();

    const swaps = {
      ...swapsSlice.reducer(undefined, { type: "init" }),
      drivers: {
        "denied-swap": {
          kind: SwapDriverKind.Start,
          phase: SwapDriverPhase.Running,
          terminal: { type: "StoppedBeforeLock" as const, content: { kind } },
        },
      },
    };
    const reloaded = swapCardsSlice.reducer(
      {
        ...swapCardsSlice.reducer(undefined, { type: "@@INIT" }),
        dismissedCards: store.getState().swapCards.dismissedCards,
      },
      extensionSnapshotReceived({ swaps } as unknown as ExtensionSnapshot),
    );
    expect(
      selectFirstSwapSetupError({ swaps, swapCards: reloaded }),
    ).toBeNull();

    store.dispatch(
      transition({
        swap_id: "denied-swap",
        kind: SwapDriverKind.Start,
        flow_id: "denied-flow",
        transition: { type: "Completed" },
      }),
    );
    expect(selectFirstSwapSetupError(store.getState())).toBeNull();
    expect(selectSwapCardIds(store.getState())).toEqual([]);
  });

  it("shows a card dismissed on a website when a snapshot has its live driver", () => {
    const terminal: TerminalSwapDriverTransition = { type: "Cancelled" };
    const swaps = (phase: SwapDriverPhase | null) => ({
      ...swapsSlice.reducer(undefined, { type: "init" }),
      drivers: {
        "website-swap": {
          kind: SwapDriverKind.Resume,
          phase,
          terminal: phase === null ? terminal : null,
        },
      },
    });
    let cards = swapCardsSlice.reducer(
      undefined,
      swapTerminalCardRecorded({ swapId: "website-swap", terminal }),
    );

    cards = swapCardsSlice.reducer(
      cards,
      extensionSnapshotReceived({
        swaps: swaps(null),
      } as unknown as ExtensionSnapshot),
    );
    expect(selectSwapCardIds({ swaps: swaps(null), swapCards: cards })).toEqual(
      [],
    );

    const live = swaps(SwapDriverPhase.Running);
    cards = swapCardsSlice.reducer(
      cards,
      extensionSnapshotReceived({
        swaps: live,
      } as unknown as ExtensionSnapshot),
    );
    expect(cards.dismissedCards).toEqual({});
    expect(selectSwapCardIds({ swaps: live, swapCards: cards })).toEqual([
      "website-swap",
    ]);
  });

  it("shows a dismissed card again when a driver snapshot lists it as live", () => {
    store.dispatch(
      transition({
        swap_id: "listed-swap",
        kind: SwapDriverKind.Resume,
        transition: { type: "Cancelled" },
      }),
    );
    dismiss("listed-swap");
    expect(selectSwapCardIds(store.getState())).toEqual([]);
    store.dispatch(browserWalletChanged());
    store.dispatch(
      engineEvent({
        channelName: "SwapDrivers",
        event: [
          {
            swap_id: "listed-swap",
            kind: SwapDriverKind.Resume,
            phase: SwapDriverPhase.Running,
          },
        ],
      }),
    );

    expect(selectSwapCardIds(store.getState())).toEqual(["listed-swap"]);
  });

  it("does not dismiss a live swap and shows a dismissed swap when it resumes", () => {
    store.dispatch(
      transition({
        swap_id: "resumable-swap",
        kind: SwapDriverKind.Resume,
        transition: {
          type: "Failed",
          content: { error: "offline", kind: SwapSetupErrorKind.Other },
        },
      }),
    );
    dismiss("resumable-swap");
    store.dispatch(
      transition({
        swap_id: "resumable-swap",
        kind: SwapDriverKind.Resume,
        transition: { type: "Started" },
      }),
    );

    expect(store.getState().swapCards.dismissedCards).not.toHaveProperty(
      "resumable-swap",
    );
    expect(selectSwapCardIds(store.getState())).toEqual(["resumable-swap"]);
  });

  it("keeps the card of a swap that is live again when its dismiss arrives", () => {
    store.dispatch(
      transition({
        swap_id: "restarted-swap",
        kind: SwapDriverKind.Resume,
        transition: { type: "Cancelled" },
      }),
    );
    store.dispatch(
      transition({
        swap_id: "restarted-swap",
        kind: SwapDriverKind.Resume,
        transition: { type: "Started" },
      }),
    );
    store.dispatch(swapTerminalCardDismissed("restarted-swap"));

    expect(store.getState().swapCards.dismissedCards).not.toHaveProperty(
      "restarted-swap",
    );
    expect(selectSwapCardIds(store.getState())).toEqual(["restarted-swap"]);
  });

  it("hides the setup widget once for each new card of a running driver", () => {
    const view = () => store.getState().swapCards.swapSetupView;
    const running = (swapIds: string[]) =>
      store.dispatch(
        engineEvent({
          channelName: "SwapDrivers",
          event: swapIds.map((swap_id) => ({
            swap_id,
            kind: SwapDriverKind.Resume,
            phase: SwapDriverPhase.Running,
          })),
        }),
      );
    expect(view().hiddenGeneration).toBe(0);

    running(["first-running"]);
    expect(view()).toEqual({
      seenSwapCardIds: ["first-running"],
      hiddenGeneration: 1,
      revealed: false,
      offeredGeneration: null,
    });

    running(["first-running"]);
    store.dispatch(newSwapOffered(1));
    store.dispatch(swapSetupRevealed());
    expect(view()).toEqual({
      seenSwapCardIds: ["first-running"],
      hiddenGeneration: 1,
      revealed: true,
      offeredGeneration: 1,
    });

    running(["first-running", "second-running"]);
    expect(view()).toEqual({
      seenSwapCardIds: ["first-running", "second-running"],
      hiddenGeneration: 2,
      revealed: false,
      offeredGeneration: 1,
    });
  });

  it("does not hide the setup widget for a running card while the extension holds a start", () => {
    store.dispatch(websiteStartHeld(true));
    store.dispatch(
      engineEvent({
        channelName: "SwapDrivers",
        event: [
          {
            swap_id: "held-running",
            kind: SwapDriverKind.Resume,
            phase: SwapDriverPhase.Running,
          },
        ],
      }),
    );
    expect(store.getState().swapCards.swapSetupView.hiddenGeneration).toBe(0);

    store.dispatch(websiteStartHeld(false));
    expect(store.getState().swapCards.swapSetupView).toMatchObject({
      seenSwapCardIds: ["held-running"],
      hiddenGeneration: 1,
    });
  });

  it("keeps the dismissed cards and the held start on a wallet change", () => {
    store.dispatch(websiteStartHeld(true));
    store.dispatch(
      transition({
        swap_id: "kept-swap",
        kind: SwapDriverKind.Resume,
        transition: { type: "Completed" },
      }),
    );
    dismiss("kept-swap");
    store.dispatch(browserWalletChanged());

    const cards = store.getState().swapCards;
    expect(cards.dismissedCards["kept-swap"]).toEqual({ type: "hidden" });
    expect(cards.websiteStart.held).toBe(true);
    store.dispatch(websiteStartHeld(false));
  });

  it("restores the dismissed cards after a reload and nothing else", async () => {
    const storage = memoryStorage();
    const first = createPersistedSwapCardsStore(storage);
    await waitForBootstrap(first.persistor);

    first.store.dispatch(swapBackupReminderShown("reminded-swap"));
    expect(first.store.getState().backupReminderVisible).toBe(true);
    first.store.dispatch(
      swapTerminalCardRecorded({
        swapId: "persisted-swap",
        terminal: { type: "Completed" },
      }),
    );
    first.store.dispatch(websiteStartHeld(true));
    first.store.dispatch(swapSetupHidden(["persisted-swap"]));
    first.store.dispatch(newSwapOffered(1));
    first.store.dispatch(swapSetupRevealed());
    await first.persistor.flush();

    const reloaded = createPersistedSwapCardsStore(storage);
    await waitForBootstrap(reloaded.persistor);

    const { _persist, ...cards } = reloaded.store.getState();
    expect(_persist.rehydrated).toBe(true);
    expect(cards).toEqual({
      ...swapCardsSlice.reducer(undefined, { type: "init" }),
      dismissedCards: { "persisted-swap": { type: "hidden" } },
    });
  });
});

it("gives a website no field of the cards", () => {
  store.dispatch(swapBackupReminderShown("private-swap"));
  const snapshot = extensionSnapshot(store.getState());

  expect(snapshot).not.toHaveProperty("swapCards");
  expect(JSON.stringify(snapshot)).not.toContain("private-swap");
});

it("gives a wallet tab the background page's cards", () => {
  const owner = swapCardsSlice.reducer(undefined, websiteStartHeld(true));

  store.dispatch(
    walletUiStateReceived({
      swapCards: JSON.parse(JSON.stringify(owner)),
    }),
  );

  expect(store.getState().swapCards).toEqual(owner);
});

function createPersistedSwapCardsStore(storage: Storage) {
  const reducer = persistReducer(
    {
      key: "swap-cards-test",
      storage,
      whitelist: [...PERSISTED_SWAP_CARDS_FIELDS],
    },
    swapCardsSlice.reducer,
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
