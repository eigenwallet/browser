import {
  type ResumableSwap,
  SwapDriverKind,
  SwapDriverPhase,
  type TauriSwapProgressEvent,
} from "gui-shared/models";
import { describe, expect, it } from "vitest";
import type { BrowserSwapDriver } from "@/state/swapsSlice";
import { openSwapsLabel, selectOpenSwaps } from "./openSwaps";

function driver(phase: SwapDriverPhase | null): BrowserSwapDriver {
  return { kind: SwapDriverKind.Resume, phase, terminal: null };
}

function event(type: TauriSwapProgressEvent["type"]) {
  return { type } as TauriSwapProgressEvent;
}

function ready(swap_id: string, state_name: string): ResumableSwap {
  return {
    type: "Ready",
    content: {
      swap_id,
      state_name,
      btc_amount: 1,
      xmr_amount: 1,
      maker_peer_id: "maker",
      btc_lock_fee: 1,
      cancel_timelock: 1,
      punish_timelock: 1,
      updated_at: "",
      warnings: [],
    },
  };
}

type LiveProgress = {
  curr: TauriSwapProgressEvent;
  prev?: TauriSwapProgressEvent;
};

describe("selectOpenSwaps", () => {
  it.each<[string, LiveProgress | null, string | null, string | null]>([
    [
      "a locked swap",
      { curr: event("BtcLockTxInMempool") },
      "btc is locked",
      "Waiting for the Bitcoin lock",
    ],
    ["a setup", { curr: event("SwapSetupInflight") }, null, null],
    [
      "a block height lookup",
      { curr: event("RetrievingMoneroBlockheight") },
      null,
      null,
    ],
    [
      "a publication",
      { curr: event("BtcLockPublishInflight") },
      null,
      "Publishing the Bitcoin lock",
    ],
    ["a punished swap", { curr: event("BtcPunished") }, null, null],
    [
      "a cooperative redeem attempt",
      { curr: event("AttemptingCooperativeRedeem") },
      null,
      null,
    ],
    [
      "a refused cooperative redeem",
      { curr: event("CooperativeRedeemRejected") },
      null,
      null,
    ],
    [
      "an accepted cooperative redeem",
      { curr: event("CooperativeRedeemAccepted") },
      null,
      "Trying a cooperative redeem",
    ],
    [
      "a Monero lock without confirmations",
      {
        curr: {
          type: "XmrLockTxInMempool",
          content: { xmr_lock_tx_target_confirmations: 10 },
        } as TauriSwapProgressEvent,
      },
      null,
      "Waiting for the Monero lock",
    ],
    [
      "a seen Monero lock",
      {
        curr: {
          type: "XmrLockTxInMempool",
          content: {
            xmr_lock_tx_confirmations: 6,
            xmr_lock_tx_target_confirmations: 10,
          },
        } as TauriSwapProgressEvent,
      },
      null,
      "Monero lock, 6 of 10 confirmations",
    ],
    [
      "a stored locked swap without progress",
      null,
      "btc is locked",
      "Resuming",
    ],
    [
      "a resuming driver after the Bitcoin lock",
      { curr: { type: "Resuming" }, prev: event("BtcLockTxInMempool") },
      null,
      "Waiting for the Bitcoin lock",
    ],
  ])("live driver with %s", (_name, swapProgress, stateName, step) => {
    expect(
      selectOpenSwaps({
        drivers: { swap: driver(SwapDriverPhase.Running) },
        progress: swapProgress == null ? {} : { swap: swapProgress },
        resumableSwaps: stateName == null ? [] : [ready("swap", stateName)],
      }),
    ).toEqual(step == null ? [] : [{ swapId: "swap", running: true, step }]);
  });

  it.each<[string, boolean, string | null]>([
    ["xmr is locked", true, "Monero locked and fully confirmed"],
    ["encrypted signature is sent", false, "Encrypted signature sent"],
    ["execution setup done", false, null],
    ["btc lock ready to publish", false, "Bitcoin lock ready to publish"],
    ["btc is locked", false, "Bitcoin locked"],
    ["btc is punished", false, null],
  ])(
    "stored %s (stopped driver: %s) waits to be resumed",
    (stateName, stoppedDriver, step) => {
      expect(
        selectOpenSwaps({
          drivers: stoppedDriver ? { swap: driver(null) } : {},
          progress: {},
          resumableSwaps: [ready("swap", stateName)],
        }),
      ).toEqual(step == null ? [] : [{ swapId: "swap", running: false, step }]);
    },
  );

  it("counts live drivers and unresumed unfinished swaps together, once each", () => {
    expect(
      selectOpenSwaps({
        drivers: {
          live: driver(SwapDriverPhase.Running),
          stopped: driver(null),
        },
        progress: { live: { curr: event("BtcLockTxInMempool") } },
        resumableSwaps: [
          ready("live", "btc is locked"),
          ready("stopped", "xmr is locked"),
          ready("waiting", "encrypted signature is sent"),
          ready("punished", "btc is punished"),
        ],
      }),
    ).toEqual([
      { swapId: "live", running: true, step: "Waiting for the Bitcoin lock" },
      {
        swapId: "stopped",
        running: false,
        step: "Monero locked and fully confirmed",
      },
      { swapId: "waiting", running: false, step: "Encrypted signature sent" },
    ]);
  });
});

describe("openSwapsLabel", () => {
  const swap = (running: boolean) => ({
    swapId: "swap",
    running,
    step: "step",
  });

  it("says running or stopped only when that fits every swap", () => {
    expect(openSwapsLabel([swap(true)])).toBe("One swap running");
    expect(openSwapsLabel([swap(true), swap(true)])).toBe("2 swaps running");
    expect(openSwapsLabel([swap(false)])).toBe("One swap stopped");
    expect(openSwapsLabel([swap(false), swap(false)])).toBe("2 swaps stopped");
    expect(openSwapsLabel([swap(true), swap(false), swap(true)])).toBe(
      "3 open swaps",
    );
  });
});
