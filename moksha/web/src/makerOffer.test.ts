import { deploymentMaker } from "./siteMaker";
import {
  ConnectionStatus,
  SwapDriverKind,
  SwapDriverPhase,
  type BidQuote,
  type ResumableSwap,
  SwapSetupErrorKind,
} from "gui-shared/models";
import { describe, expect, it } from "vitest";
import browserSwapsReducer, {
  type BrowserSwapDriver,
  selectSwapCardIds,
  swapDriverTransitionReceived,
  swapStartStepReceived,
  swapTerminalCardDismissed,
} from "./browserSwapsSlice";
import browserTakerReducer, {
  makerQuoteReceived,
  makerSubscribed,
  resumableSwapsReceived,
  walletReady,
} from "./browserTakerSlice";
import { approvalEventReceived, rpcReducer } from "gui-shared/store";
import {
  selectDismissedSwapFailures,
  selectMakerOfferView,
  selectPendingLockBitcoinApproval,
  selectSwapCardAction,
  selectVisibleResumableSwaps,
  type SwapCardAction,
} from "./makerOffer";
import type { BrowserRootState } from "./store";

const quote: BidQuote = {
  price: 0.005,
  min_quantity: 10_000,
  max_quantity: 1_000_000,
  refund_policy: { type: "FullRefund" },
};

const wallet = {
  mnemonic: "seed words",
  fingerprint: "wallet-id",
  address: "wallet-address",
  network: "testnet",
  peer_id: "wallet-peer",
} as const;

const approvalDetails = {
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

describe("swap start presentation", () => {
  it("keeps a pre-approval start in the form, then moves its Run flow to the cards", () => {
    let swaps = browserSwapsReducer(
      undefined,
      swapStartStepReceived({
        flow_id: "flow-1",
        step: { type: "Starting", content: { swap_id: "swap-1" } },
        answered: false,
      }),
    );
    swaps = browserSwapsReducer(
      swaps,
      swapDriverTransitionReceived({
        swap_id: "swap-1",
        kind: SwapDriverKind.Start,
        flow_id: "flow-1",
        transition: { type: "Started" },
      }),
    );

    expect(selectMakerOfferView(rootState(swaps))).toMatchObject({
      type: "starting",
      flow: { swap_id: "swap-1" },
    });
    expect(selectSwapCardIds(swaps)).toEqual([]);

    swaps = browserSwapsReducer(
      swaps,
      swapStartStepReceived({
        flow_id: "flow-1",
        step: { type: "Run", content: { swap_id: "swap-1" } },
        answered: false,
      }),
    );

    expect(selectMakerOfferView(rootState(swaps))).toEqual({
      type: "quoted",
      quote,
    });
    expect(selectSwapCardIds(swaps)).toEqual(["swap-1"]);
  });

  it.each<[string, boolean, ConnectionStatus | null, number | null, object]>([
    ["without a subscription", false, null, null, { type: "idle" }],
    [
      "disconnected without a scheduled redial",
      true,
      ConnectionStatus.Disconnected,
      null,
      { type: "disconnected", nextAttemptAtMs: null },
    ],
    [
      "disconnected with the scheduler's deadline",
      true,
      ConnectionStatus.Disconnected,
      43_000,
      { type: "disconnected", nextAttemptAtMs: 43_000 },
    ],
  ])(
    "shows the maker %s",
    (_name, subscribed, connection, nextAttemptAtMs, view) => {
      let browserTaker = browserTakerReducer(undefined, walletReady(wallet));
      if (subscribed) {
        browserTaker = browserTakerReducer(
          browserTaker,
          makerSubscribed({
            maker: deploymentMaker(browserTaker.network).address,
            peer_id: "maker-peer",
          }),
        );
      }
      const state = {
        browserTaker: {
          ...browserTaker,
          nextRedialAttemptAtMs:
            nextAttemptAtMs == null ? {} : { "maker-peer": nextAttemptAtMs },
        },
        browserSwaps: browserSwapsReducer(undefined, { type: "initial" }),
        p2p: {
          connectionStatus:
            connection == null ? {} : { "maker-peer": connection },
          lastAddress: {},
          quoteStatus: {},
        },
      } as unknown as BrowserRootState;

      expect(selectMakerOfferView(state)).toEqual(view);
    },
  );

  it("matches a pending approval to its swap's card and nothing else", () => {
    const request = {
      request_id: "approval-1",
      request: { type: "LockBitcoin", content: approvalDetails },
    } as const;
    let rpc = rpcReducer(
      undefined,
      approvalEventReceived({
        ...request,
        request_status: {
          state: "Pending",
          content: { expiration_ts: 2_000_000_000 },
        },
      }),
    );
    let state = {
      ...rootState(browserSwapsReducer(undefined, { type: "" })),
      rpc,
    };

    expect(selectPendingLockBitcoinApproval(state, "swap-1")).toMatchObject({
      request_id: "approval-1",
      request_status: { state: "Pending" },
    });
    expect(selectPendingLockBitcoinApproval(state, "swap-2")).toBeNull();

    rpc = rpcReducer(
      rpc,
      approvalEventReceived({
        ...request,
        request_status: { state: "Rejected" },
      }),
    );
    state = { ...state, rpc };

    expect(selectPendingLockBitcoinApproval(state, "swap-1")).toBeNull();
  });
});

describe("swap card presentation", () => {
  it.each<[BrowserSwapDriver, SwapCardAction]>([
    [
      {
        kind: SwapDriverKind.Resume,
        phase: null,
        terminal: { type: "Completed" },
      },
      { type: "dismiss", label: "Done" },
    ],
    [
      {
        kind: SwapDriverKind.Resume,
        phase: null,
        terminal: { type: "Cancelled" },
      },
      { type: "dismiss", label: "Dismiss" },
    ],
    [
      {
        kind: SwapDriverKind.Resume,
        phase: null,
        terminal: {
          type: "Failed",
          content: { error: "offline", kind: SwapSetupErrorKind.Other },
        },
      },
      { type: "dismiss", label: "Archive error" },
    ],
    [
      {
        kind: SwapDriverKind.Resume,
        phase: SwapDriverPhase.Running,
        terminal: null,
      },
      { type: "cancel", stopping: false },
    ],
  ])(
    "offers terminal dismissal but keeps live cancellation distinct (%o)",
    (driver, action) => {
      expect(selectSwapCardAction(driver)).toEqual(action);
    },
  );

  it("keeps a dismissed failed swap in the resumable list", () => {
    let swaps = browserSwapsReducer(
      undefined,
      swapDriverTransitionReceived({
        swap_id: "failed-swap",
        kind: SwapDriverKind.Resume,
        transition: {
          type: "Failed",
          content: { error: "maker offline", kind: SwapSetupErrorKind.Other },
        },
      }),
    );
    swaps = browserSwapsReducer(
      swaps,
      swapTerminalCardDismissed("failed-swap"),
    );
    const resumable: ResumableSwap = {
      type: "Ready",
      content: {
        swap_id: "failed-swap",
        btc_amount: 100_000,
        xmr_amount: 2_000_000_000_000,
        btc_lock_fee: 1_000,
        cancel_timelock: 20,
        punish_timelock: 40,
        state_name: "btc is locked",
        updated_at: "2026-08-17 12:00:00 UTC",
        warnings: [],
      },
    };
    const initial = rootState(swaps);
    const state = {
      ...initial,
      browserTaker: browserTakerReducer(
        initial.browserTaker,
        resumableSwapsReceived([resumable]),
      ),
    } as unknown as BrowserRootState;

    expect(selectSwapCardIds(swaps)).toEqual([]);
    expect(selectDismissedSwapFailures(state)).toEqual([
      { swapId: "failed-swap", error: "maker offline" },
    ]);
    expect(selectVisibleResumableSwaps(state)).toEqual([resumable]);
  });
});

function rootState(
  browserSwaps: ReturnType<typeof browserSwapsReducer>,
): BrowserRootState {
  let browserTaker = browserTakerReducer(undefined, walletReady(wallet));
  const maker = deploymentMaker(browserTaker.network).address;
  browserTaker = browserTakerReducer(
    browserTaker,
    makerSubscribed({ maker, peer_id: "maker-peer" }),
  );
  browserTaker = browserTakerReducer(
    browserTaker,
    makerQuoteReceived({ peer_id: "maker-peer", quote }),
  );

  return {
    browserTaker,
    browserSwaps,
    p2p: { connectionStatus: {}, lastAddress: {}, quoteStatus: {} },
  } as unknown as BrowserRootState;
}
