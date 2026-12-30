// @vitest-environment jsdom
import {
  SwapDriverKind,
  SwapDriverPhase,
  SwapSetupErrorKind,
  type SwapDriverTransition,
  type SwapStartRequest,
  type TauriSwapProgressEventWrapper,
} from "gui-shared/models";
import { describe, expect, it } from "vitest";
import { engineEvent } from "@/protocol/engineEvent";
import { walletUiStateReceived } from "@/protocol/walletUiProtocol";
import { PRIVATE_ENGINE_ERROR } from "./extensionProtocol";
import { widgetSnapshot, widgetSnapshotReceived } from "./widgetSnapshot";
import { store } from "./store";
import {
  browserWalletChanged,
  selectPreRunStartFlow,
  selectSwapStopsBeforeLock,
  swapDriverPhasesLost,
  swapDriverQueryStopped,
  swapsSlice,
  type SwapsState,
} from "./swapsSlice";

const reduce = swapsSlice.reducer;
const progress = (event: TauriSwapProgressEventWrapper) =>
  engineEvent({ channelName: "SwapProgress", event });
const startStep = (event: SwapStartRequest) =>
  engineEvent({ channelName: "SwapStart", event });
const transition = (event: SwapDriverTransition) =>
  engineEvent({ channelName: "SwapDriverTransition", event });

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

describe("swapsSlice", () => {
  it("releases a failed setup slot and keeps the failure on its driver", () => {
    const error = "Failed to setup swap after retries";
    let state = reduce(
      undefined,
      startStep({
        flow_id: "failed-flow",
        step: { type: "Starting", content: { swap_id: "failed-swap" } },
        answered: false,
      }),
    );
    state = reduce(
      state,
      transition({
        swap_id: "failed-swap",
        run_id: "run",
        kind: SwapDriverKind.Start,
        flow_id: "failed-flow",
        transition: { type: "Started" },
      }),
    );
    expect(selectPreRunStartFlow({ swaps: state })?.swap_id).toBe(
      "failed-swap",
    );

    state = reduce(
      state,
      transition({
        swap_id: "failed-swap",
        run_id: "run",
        kind: SwapDriverKind.Start,
        flow_id: "failed-flow",
        transition: {
          type: "Failed",
          content: { error, kind: SwapSetupErrorKind.WalletBusy },
        },
      }),
    );

    expect(selectPreRunStartFlow({ swaps: state })).toBeNull();
    expect(state.startFlows).toEqual({});
    expect(state.drivers["failed-swap"].terminal).toEqual({
      type: "Failed",
      content: { error, kind: SwapSetupErrorKind.WalletBusy },
    });
  });

  it("forgets a declined offer", () => {
    let state = reduce(
      undefined,
      startStep({
        flow_id: "flow-1",
        step: { type: "Starting", content: { swap_id: "swap-1" } },
        answered: false,
      }),
    );
    state = reduce(
      state,
      startStep({
        flow_id: "flow-1",
        step: {
          type: "Approve",
          content: { details, context: {}, expiration_ts: 0, answer: false },
        },
        answered: true,
      }),
    );

    expect(state).toEqual(reduce(undefined, { type: "init" }));
  });

  it("keeps the amounts of a resumable swap after the list drops it", () => {
    let state = reduce(
      undefined,
      engineEvent({
        channelName: "ResumableSwaps",
        event: [
          {
            type: "Ready",
            content: {
              swap_id: "swap",
              btc_amount: 123_456,
              xmr_amount: 987_654_321_000,
              maker_peer_id: "maker",
              btc_lock_fee: 1_000,
              cancel_timelock: 12,
              punish_timelock: 6,
              state_name: "btc refund is published",
              updated_at: "2026-10-27 00:00:00.0 +00:00:00",
              warnings: [],
            },
          },
        ],
      }),
    );
    state = reduce(
      state,
      engineEvent({ channelName: "ResumableSwaps", event: [] }),
    );

    expect(state.approvedAmounts.swap).toEqual({
      btc_amount: 123_456,
      xmr_amount: 987_654_321_000,
    });
  });

  it("clears old-wallet drivers and progress on a wallet change", () => {
    let state = reduce(
      undefined,
      transition({
        swap_id: "old-swap",
        run_id: "run",
        kind: SwapDriverKind.Resume,
        transition: { type: "Started" },
      }),
    );
    expect(state.drivers["old-swap"].phase).toBe(SwapDriverPhase.Running);

    state = reduce(state, browserWalletChanged());

    expect(state).toEqual(reduce(undefined, { type: "init" }));
  });

  it("keeps a terminal outcome when a driver snapshot replaces the live view", () => {
    let state = reduce(
      undefined,
      transition({
        swap_id: "ended",
        run_id: "run",
        kind: SwapDriverKind.Resume,
        transition: { type: "Cancelled" },
      }),
    );
    const { terminalId } = state.drivers.ended;
    expect(terminalId).toBeDefined();
    state = reduce(
      state,
      transition({
        swap_id: "live",
        run_id: "run",
        kind: SwapDriverKind.Resume,
        transition: { type: "Started" },
      }),
    );
    state = reduce(
      state,
      engineEvent({
        channelName: "SwapDrivers",
        event: [
          {
            swap_id: "ended",
            run_id: "run",
            kind: SwapDriverKind.Resume,
            phase: SwapDriverPhase.Running,
          },
        ],
      }),
    );

    expect(state.drivers.ended).toEqual({
      kind: SwapDriverKind.Resume,
      flow_id: undefined,
      phase: SwapDriverPhase.Running,
      terminal: { type: "Cancelled" },
      terminalId,
      runId: "run",
    });
    expect(state.drivers.live.phase).toBeNull();
  });

  it.each([swapDriverPhasesLost(), swapDriverQueryStopped("engine gone")])(
    "does not leave a driver phase live after $type",
    (action) => {
      let state = reduce(
        undefined,
        transition({
          swap_id: "swap",
          run_id: "run",
          kind: SwapDriverKind.Resume,
          transition: { type: "Started" },
        }),
      );
      state = reduce(state, action);

      expect(state.drivers.swap.phase).toBeNull();
      expect(state.drivers.swap.kind).toBe(SwapDriverKind.Resume);
    },
  );

  it("keeps a retrying release live and preserves the protocol state", () => {
    let state = reduce(
      undefined,
      progress({
        swap_id: "retrying-swap",
        event: { type: "BtcLockPublishInflight" },
      }),
    );
    for (const at of [43_000, 44_000]) {
      state = reduce(
        state,
        progress({
          swap_id: "retrying-swap",
          event: {
            type: "Released",
            content: { next_auto_resume_at_unix_ms: at },
          },
        }),
      );
    }
    state = reduce(
      state,
      transition({
        swap_id: "retrying-swap",
        run_id: "run",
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
      runId: "run",
    });
  });

  it("keeps the protocol state while a suspended swap resumes", () => {
    let state = reduce(
      undefined,
      progress({
        swap_id: "resumed-swap",
        event: { type: "XmrLockTxInMempool" } as never,
      }),
    );
    for (const type of ["Released", "Resuming", "Resuming"] as const) {
      state = reduce(
        state,
        progress({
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

  it("keeps the approved amounts after the flow moves on to Run, and drops them on a wallet change", () => {
    let state = reduce(
      undefined,
      startStep({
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
    const amounts = { btc_amount: 100_000, xmr_amount: 2_000_000_000_000 };
    expect(state.approvedAmounts["swap-1"]).toEqual(amounts);
    expect(state.approvedDetails["swap-1"]).toEqual(details);

    state = reduce(
      state,
      startStep({
        flow_id: "flow-1",
        step: { type: "Run", content: { swap_id: "swap-1" } },
        answered: true,
      }),
    );
    expect(state.approvedAmounts["swap-1"]).toEqual(amounts);
    expect(state.approvedDetails["swap-1"]).toEqual(details);

    state = reduce(state, browserWalletChanged());
    expect(state.approvedAmounts).toEqual({});
    expect(state.approvedDetails).toEqual({});
  });
});

describe("selectSwapStopsBeforeLock", () => {
  const start = reduce(
    undefined,
    startStep({
      flow_id: "flow-1",
      step: { type: "Starting", content: { swap_id: "swap-1" } },
      answered: false,
    }),
  );
  const step = (answer: boolean | undefined) =>
    reduce(
      start,
      startStep({
        flow_id: "flow-1",
        step: {
          type: "Approve",
          content: { details, context: {}, expiration_ts: 0, answer },
        },
        answered: answer !== undefined,
      }),
    );

  const accepted = step(true);

  it.each<[string, SwapsState, string, boolean]>([
    ["the first step", start, "swap-1", true],
    ["an unanswered offer", step(undefined), "swap-1", true],
    ["an accepted offer", accepted, "swap-1", false],
    [
      "the Monero node check, before an answer",
      reduce(
        start,
        progress({
          swap_id: "swap-1",
          event: { type: "CheckingMoneroNodeConnectivity" },
        }),
      ),
      "swap-1",
      true,
    ],
    [
      "a setup, before an answer",
      reduce(
        start,
        progress({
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
      reduce(
        accepted,
        progress({
          swap_id: "swap-1",
          event: { type: "CheckingMoneroNodeConnectivity" },
        }),
      ),
      "swap-1",
      false,
    ],
    [
      "a swap the driver owns",
      reduce(
        accepted,
        startStep({
          flow_id: "flow-1",
          step: { type: "Run", content: { swap_id: "swap-1" } },
          answered: true,
        }),
      ),
      "swap-1",
      false,
    ],
    ["a swap without a start flow", start, "resumed", false],
  ])("holds at %s", (_, swaps, swapId, holds) => {
    expect(selectSwapStopsBeforeLock({ swaps }, swapId)).toBe(holds);
  });
});

it("gives a widget the run data of each swap without its private details", () => {
  store.dispatch(browserWalletChanged());
  store.dispatch(
    startStep({
      flow_id: "flow-1",
      request_id: "request-1",
      step: {
        type: "Approve",
        content: {
          details,
          context: { website_origin: "https://site.test" },
          expiration_ts: 0,
          answer: undefined,
        },
      },
      answered: false,
    }),
  );
  store.dispatch(
    transition({
      swap_id: "swap-2",
      run_id: "run",
      kind: SwapDriverKind.Resume,
      transition: {
        type: "Failed",
        content: { error: "/home/user/secret", kind: SwapSetupErrorKind.Other },
      },
    }),
  );

  const snapshot = widgetSnapshot(store.getState(), {
    makerPeer: "maker-peer",
    ownsSwap: () => true,
    walletToken: () => "token",
    bitcoinRevision: () => 1,
  });
  expect(Object.keys(snapshot.swaps).sort()).toEqual([
    "drivers",
    "progress",
    "startFlows",
  ]);
  expect(JSON.stringify(snapshot)).not.toContain("https://site.test");
  expect(snapshot.swaps.startFlows["flow-1"]).toEqual({
    swap_id: details.swap_id,
    request: { step: { type: "Approve", content: { answer: undefined } } },
  });
  expect(snapshot.swaps.drivers["swap-2"].terminal).toEqual({
    type: "Failed",
    content: { error: PRIVATE_ENGINE_ERROR, kind: SwapSetupErrorKind.Other },
  });

  store.dispatch(browserWalletChanged());
  store.dispatch(widgetSnapshotReceived(snapshot));
  expect(store.getState().swaps).toMatchObject(snapshot.swaps);
});

it("gives a wallet tab the background page's swaps", () => {
  const owner = reduce(
    undefined,
    transition({
      swap_id: "tab-swap",
      run_id: "run",
      kind: SwapDriverKind.Resume,
      transition: { type: "Started" },
    }),
  );

  store.dispatch(
    walletUiStateReceived({ swaps: JSON.parse(JSON.stringify(owner)) }),
  );

  expect(store.getState().swaps).toEqual(owner);
});
