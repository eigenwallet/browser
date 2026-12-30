import { deploymentMaker } from "@/shared/lib/siteMaker";
import {
  ConnectionStatus,
  SwapDriverKind,
  SwapDriverPhase,
  type BidQuote,
  type ResumableSwap,
  SwapSetupErrorKind,
} from "gui-shared/models";
import { describe, expect, it } from "vitest";
import {
  swapCardsSlice,
  selectSwapCardIds,
  swapCardHidden,
} from "@/state/swapCardsSlice";
import { swapsSlice, type BrowserSwapDriver } from "@/state/swapsSlice";
import { makerSlice } from "@/state/makerSlice";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";
import { walletReady, walletSlice } from "@/state/walletSlice";
import { approvalEventReceived, rpcReducer } from "gui-shared/store";
import {
  selectMakerOfferView,
  selectPendingLockBitcoinApproval,
  selectSwapCardAction,
  selectVisibleResumableSwaps,
  type SwapCardAction,
} from "./makerOffer";
import type { BrowserRootState } from "@/state/store";
import { engineEvent } from "@/protocol/engineEvent";
import { historySlice } from "@/state/historySlice";

const quote: BidQuote = {
  price: 0.005,
  min_quantity: 10_000,
  max_quantity: 1_000_000,
  refund_policy: { type: "FullRefund" },
};

const wallet = {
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
    let swaps = swapsSlice.reducer(
      undefined,
      engineEvent({
        channelName: "SwapStart",
        event: {
          flow_id: "flow-1",
          step: { type: "Starting", content: { swap_id: "swap-1" } },
          answered: false,
        },
      }),
    );
    swaps = swapsSlice.reducer(
      swaps,
      engineEvent({
        channelName: "SwapDriverTransition",
        event: {
          swap_id: "swap-1",
          run_id: "run",
          kind: SwapDriverKind.Start,
          flow_id: "flow-1",
          transition: { type: "Started" },
        },
      }),
    );

    expect(selectMakerOfferView(rootState(swaps))).toMatchObject({
      type: "starting",
      flow: { swap_id: "swap-1" },
    });
    expect(selectSwapCardIds(rootState(swaps))).toEqual([]);

    swaps = swapsSlice.reducer(
      swaps,
      engineEvent({
        channelName: "SwapStart",
        event: {
          flow_id: "flow-1",
          step: { type: "Run", content: { swap_id: "swap-1" } },
          answered: false,
        },
      }),
    );

    expect(selectMakerOfferView(rootState(swaps))).toEqual({
      type: "quoted",
      quote,
    });
    expect(selectSwapCardIds(rootState(swaps))).toEqual(["swap-1"]);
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
      let maker = makerSlice.reducer(undefined, walletReady(wallet));
      if (subscribed) {
        maker = makerSlice.reducer(
          maker,
          engineEvent({
            channelName: "MakerSubscribed",
            event: {
              maker: deploymentMaker(BUILD_NETWORK).address,
              peer_id: "maker-peer",
            },
          }),
        );
      }
      const state = {
        maker: {
          ...maker,
          nextRedialAttemptAtMs:
            nextAttemptAtMs == null ? {} : { "maker-peer": nextAttemptAtMs },
        },
        wallet: walletSlice.reducer(undefined, walletReady(wallet)),
        swaps: swapsSlice.reducer(undefined, { type: "initial" }),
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

  it("gives the same view until one of its inputs changes", () => {
    const state = rootState(swapsSlice.reducer(undefined, { type: "init" }));
    const view = selectMakerOfferView(state);
    expect(view).toEqual({ type: "quoted", quote });
    expect(selectMakerOfferView(state)).toBe(view);
    expect(
      selectMakerOfferView({
        ...state,
        p2p: { ...state.p2p, lastAddress: { "maker-peer": "/ip4/1.2.3.4" } },
      }),
    ).toBe(view);

    const newQuote = { ...quote, price: 0.006 };
    const requoted = {
      ...state,
      maker: { ...state.maker, quotes: { "maker-peer": newQuote } },
    };
    expect(selectMakerOfferView(requoted)).not.toBe(view);
    expect(selectMakerOfferView(requoted)).toEqual({
      type: "quoted",
      quote: newQuote,
    });
  });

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
      ...rootState(swapsSlice.reducer(undefined, { type: "" })),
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
    const swaps = swapsSlice.reducer(
      undefined,
      engineEvent({
        channelName: "SwapDriverTransition",
        event: {
          swap_id: "failed-swap",
          run_id: "run",
          kind: SwapDriverKind.Resume,
          transition: {
            type: "Failed",
            content: { error: "maker offline", kind: SwapSetupErrorKind.Other },
          },
        },
      }),
    );
    const cards = swapCardsSlice.reducer(
      undefined,
      swapCardHidden("failed-swap"),
    );
    const resumable: ResumableSwap = {
      type: "Ready",
      content: {
        swap_id: "failed-swap",
        btc_amount: 100_000,
        xmr_amount: 2_000_000_000_000,
        maker_peer_id: "maker",
        btc_lock_fee: 1_000,
        cancel_timelock: 20,
        punish_timelock: 40,
        state_name: "btc is locked",
        updated_at: "2026-08-17 12:00:00 UTC",
        warnings: [],
      },
    };
    const initial = rootState(swaps, cards);
    const state = {
      ...initial,
      history: historySlice.reducer(
        undefined,
        engineEvent({ channelName: "ResumableSwaps", event: [resumable] }),
      ),
    } as unknown as BrowserRootState;

    expect(selectSwapCardIds(state)).toEqual([]);
    expect(selectVisibleResumableSwaps(state)).toEqual([resumable]);
  });
});

function rootState(
  swaps: ReturnType<typeof swapsSlice.reducer>,
  swapCards = swapCardsSlice.reducer(undefined, { type: "init" }),
): BrowserRootState {
  let maker = makerSlice.reducer(undefined, walletReady(wallet));
  maker = makerSlice.reducer(
    maker,
    engineEvent({
      channelName: "MakerSubscribed",
      event: {
        maker: deploymentMaker(BUILD_NETWORK).address,
        peer_id: "maker-peer",
      },
    }),
  );
  maker = makerSlice.reducer(
    maker,
    engineEvent({
      channelName: "MakerQuote",
      event: { peer_id: "maker-peer", quote },
    }),
  );

  return {
    maker,
    wallet: walletSlice.reducer(undefined, walletReady(wallet)),
    swaps,
    swapCards,
    p2p: { connectionStatus: {}, lastAddress: {}, quoteStatus: {} },
  } as unknown as BrowserRootState;
}
