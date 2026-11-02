import { deploymentMaker } from "./siteMaker";
import {
  SwapDriverKind,
  SwapDriverPhase,
  type BidQuote,
  type ResumableSwap,
} from "gui-shared/models";
import { describe, expect, it } from "vitest";
import browserSwapsReducer, {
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
} from "./makerOffer";
import type { BrowserRootState } from "./store";

const quote: BidQuote = {
  price: 0.005,
  min_quantity: 10_000,
  max_quantity: 1_000_000,
  refund_policy: { type: "FullRefund" },
};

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
  it("keeps a pre-approval start in the form and out of the card list", () => {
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
  });

  it("moves a Run flow to the cards and frees the form for the quote", () => {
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

  it("returns a failed setup to the quoted form while keeping its card", () => {
    let swaps = browserSwapsReducer(
      undefined,
      swapStartStepReceived({
        flow_id: "failed-flow",
        step: { type: "Starting", content: { swap_id: "failed-swap" } },
        answered: false,
      }),
    );
    swaps = browserSwapsReducer(
      swaps,
      swapDriverTransitionReceived({
        swap_id: "failed-swap",
        kind: SwapDriverKind.Start,
        flow_id: "failed-flow",
        transition: { type: "Started" },
      }),
    );
    swaps = browserSwapsReducer(
      swaps,
      swapDriverTransitionReceived({
        swap_id: "failed-swap",
        kind: SwapDriverKind.Start,
        flow_id: "failed-flow",
        transition: {
          type: "Failed",
          content: {
            error:
              "The maker proposed 0.00001000 BTC; our estimate is 0.00004000 BTC",
          },
        },
      }),
    );

    expect(selectMakerOfferView(rootState(swaps))).toEqual({
      type: "quoted",
      quote,
    });
    expect(selectSwapCardIds(swaps)).toEqual(["failed-swap"]);

    swaps = browserSwapsReducer(
      swaps,
      swapStartStepReceived({
        flow_id: "next-flow",
        step: { type: "Starting", content: { swap_id: "next-swap" } },
        answered: false,
      }),
    );

    expect(selectMakerOfferView(rootState(swaps))).toMatchObject({
      type: "starting",
      flow: { swap_id: "next-swap" },
    });
    expect(selectSwapCardIds(swaps)).toEqual(["failed-swap"]);
  });

  it("releases the form after an approval is denied", () => {
    let swaps = browserSwapsReducer(
      undefined,
      swapStartStepReceived({
        flow_id: "flow-1",
        request_id: "approval-1",
        step: {
          type: "Approve",
          content: {
            context: {},
            details: approvalDetails,
            expiration_ts: 2_000_000_000,
          },
        },
        answered: false,
      }),
    );

    const pending = selectMakerOfferView(rootState(swaps));
    expect(pending.type).toBe("approving");
    expect(pending.type).not.toBe("quoted");
    expect(selectSwapCardIds(swaps)).toEqual([]);

    swaps = browserSwapsReducer(
      swaps,
      swapStartStepReceived({
        flow_id: "flow-1",
        request_id: "approval-1",
        step: {
          type: "Approve",
          content: {
            context: {},
            details: approvalDetails,
            expiration_ts: 2_000_000_000,
            answer: false,
          },
        },
        answered: true,
      }),
    );

    expect(selectMakerOfferView(rootState(swaps))).toMatchObject({
      type: "quoted",
    });
    expect(selectSwapCardIds(swaps)).toEqual([]);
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
  it("offers terminal dismissal but keeps live cancellation distinct", () => {
    expect(
      selectSwapCardAction({
        kind: SwapDriverKind.Resume,
        phase: null,
        terminal: { type: "Completed" },
      }),
    ).toEqual({ type: "dismiss", label: "Done" });
    expect(
      selectSwapCardAction({
        kind: SwapDriverKind.Resume,
        phase: null,
        terminal: { type: "Cancelled" },
      }),
    ).toEqual({ type: "dismiss", label: "Dismiss" });
    expect(
      selectSwapCardAction({
        kind: SwapDriverKind.Resume,
        phase: null,
        terminal: { type: "Failed", content: { error: "offline" } },
      }),
    ).toEqual({ type: "dismiss", label: "Archive error" });
    expect(
      selectSwapCardAction({
        kind: SwapDriverKind.Resume,
        phase: SwapDriverPhase.Running,
        terminal: null,
      }),
    ).toEqual({ type: "cancel", stopping: false });
  });

  it("keeps a dismissed failed swap in the resumable list", () => {
    let swaps = browserSwapsReducer(
      undefined,
      swapDriverTransitionReceived({
        swap_id: "failed-swap",
        kind: SwapDriverKind.Resume,
        transition: { type: "Failed", content: { error: "maker offline" } },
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
  let browserTaker = browserTakerReducer(
    undefined,
    walletReady({
      mnemonic: "seed words",
      fingerprint: "wallet-id",
      address: "wallet-address",
      network: "testnet",
      peer_id: "wallet-peer",
    }),
  );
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
