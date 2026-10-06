import {
  type ResumableSwap,
  SwapDriverKind,
  SwapDriverPhase,
  type TauriSwapProgressEvent,
} from "gui-shared/models";
import { describe, expect, it } from "vitest";
import type { BrowserSwapDriver } from "./browserSwapsSlice";
import { selectOpenSwaps } from "./openSwaps";

function driver(phase: SwapDriverPhase | null): BrowserSwapDriver {
  return { kind: SwapDriverKind.Resume, phase, terminal: null };
}

function progress(type: TauriSwapProgressEvent["type"]) {
  return { curr: { type } as TauriSwapProgressEvent };
}

function ready(swap_id: string, state_name: string): ResumableSwap {
  return {
    type: "Ready",
    content: {
      swap_id,
      state_name,
      btc_amount: 1,
      xmr_amount: 1,
      btc_lock_fee: 1,
      cancel_timelock: 1,
      punish_timelock: 1,
      updated_at: "",
      warnings: [],
    },
  };
}

describe("selectOpenSwaps", () => {
  it("counts live drivers and unresumed unfinished swaps, once each", () => {
    expect(
      selectOpenSwaps({
        drivers: {
          live: driver(SwapDriverPhase.Running),
          stopped: driver(null),
        },
        progress: { live: progress("BtcLockTxInMempool") },
        resumableSwaps: [
          ready("live", "btc is locked"),
          ready("stopped", "xmr is locked"),
          ready("waiting", "encrypted signature is sent"),
        ],
      }),
    ).toEqual([
      { swapId: "live", running: true, stateName: "BtcLockTxInMempool" },
      { swapId: "stopped", running: false, stateName: "xmr is locked" },
      {
        swapId: "waiting",
        running: false,
        stateName: "encrypted signature is sent",
      },
    ]);
  });

  it("starts warning when Bitcoin publication begins", () => {
    expect(
      selectOpenSwaps({
        drivers: {
          setup: driver(SwapDriverPhase.Running),
          height: driver(SwapDriverPhase.Running),
          publishing: driver(SwapDriverPhase.Running),
        },
        progress: {
          setup: progress("SwapSetupInflight"),
          height: progress("RetrievingMoneroBlockheight"),
          publishing: progress("BtcLockPublishInflight"),
        },
        resumableSwaps: [],
      }),
    ).toEqual([
      {
        swapId: "publishing",
        running: true,
        stateName: "BtcLockPublishInflight",
      },
    ]);
  });

  it("treats a publication-ready persisted state as possibly broadcast", () => {
    expect(
      selectOpenSwaps({
        drivers: {},
        progress: {},
        resumableSwaps: [
          ready("setup", "execution setup done"),
          ready("ready", "btc lock ready to publish"),
          ready("locked", "btc is locked"),
        ],
      }),
    ).toEqual([
      {
        swapId: "ready",
        running: false,
        stateName: "btc lock ready to publish",
      },
      { swapId: "locked", running: false, stateName: "btc is locked" },
    ]);
  });

  it("leaves punished swaps and their cooperative redeem attempts out", () => {
    expect(
      selectOpenSwaps({
        drivers: {
          punished: driver(SwapDriverPhase.Running),
          asking: driver(SwapDriverPhase.Running),
          refused: driver(SwapDriverPhase.Running),
          accepted: driver(SwapDriverPhase.Running),
        },
        progress: {
          punished: progress("BtcPunished"),
          asking: progress("AttemptingCooperativeRedeem"),
          refused: progress("CooperativeRedeemRejected"),
          accepted: progress("CooperativeRedeemAccepted"),
        },
        resumableSwaps: [ready("stored", "btc is punished")],
      }),
    ).toEqual([
      {
        swapId: "accepted",
        running: true,
        stateName: "CooperativeRedeemAccepted",
      },
    ]);
  });

  it("is empty when nothing is running or waiting", () => {
    expect(
      selectOpenSwaps({ drivers: {}, progress: {}, resumableSwaps: [] }),
    ).toEqual([]);
  });
});
