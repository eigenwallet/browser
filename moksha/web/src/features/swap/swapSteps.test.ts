import type { SwapState, TauriSwapProgressEvent } from "gui-shared/models";
import { describe, expect, it } from "vitest";
import { swapSteps } from "./swapSteps";

type EventType = TauriSwapProgressEvent["type"];

function state(
  curr: EventType,
  prev: EventType | null = null,
  content: object = {},
): SwapState {
  return {
    curr: { type: curr, content } as TauriSwapProgressEvent,
    prev: prev == null ? null : ({ type: prev } as TauriSwapProgressEvent),
  } as SwapState;
}

const HAPPY = [
  "You lock Bitcoin",
  "Seller locks Monero",
  "Seller redeems Bitcoin",
  "You redeem Monero",
];
const REFUND = [
  "Timelock expires",
  "You cancel the swap",
  "You refund Bitcoin",
];
const PARTIAL = [
  ...REFUND,
  "Deposit timelock expires",
  "You reclaim the deposit",
];
const WITHHOLD = [...REFUND, "Seller withholds the deposit"];
const PUNISHED = {
  done: ["Timelock expires", "You cancel the swap", "Seller takes the Bitcoin"],
  current: "You ask for the Monero",
  remaining: [],
};

function depositWait(blocksUntilExpiry: number) {
  return state("WaitingForEarnestDepositTimelockExpiration", null, {
    target_blocks: 144,
    blocks_until_expiry: blocksUntilExpiry,
  });
}

describe("swapSteps", () => {
  it.each<[string, SwapState | null]>([
    ["no state", null],
    ["Resuming", state("Resuming")],
    ["Released", state("Released")],
    ["Resuming after Released", state("Resuming", "Released")],
  ])("has no steps before the first protocol event: %s", (_name, swap) => {
    expect(swapSteps(swap)).toBeNull();
  });

  it.each<[string, SwapState, string[], string | null, string[]]>([
    [
      "BtcLockTxInMempool",
      state("BtcLockTxInMempool"),
      [],
      HAPPY[0],
      HAPPY.slice(1),
    ],
    [
      "XmrLockTxInMempool",
      state("XmrLockTxInMempool"),
      HAPPY.slice(0, 1),
      HAPPY[1],
      HAPPY.slice(2),
    ],
    [
      "EncryptedSignatureSent",
      state("EncryptedSignatureSent"),
      HAPPY.slice(0, 2),
      HAPPY[2],
      HAPPY.slice(3),
    ],
    [
      "XmrRedeemPublished",
      state("XmrRedeemPublished"),
      HAPPY.slice(0, 3),
      HAPPY[3],
      [],
    ],
    ["XmrRedeemed", state("XmrRedeemed"), HAPPY, null, []],
    [
      "WaitingForCancelTimelockExpiration",
      state("WaitingForCancelTimelockExpiration"),
      [],
      REFUND[0],
      REFUND.slice(1),
    ],
    [
      "CancelTimelockExpired",
      state("CancelTimelockExpired"),
      REFUND.slice(0, 1),
      REFUND[1],
      REFUND.slice(2),
    ],
    [
      "BtcCancelPublished",
      state("BtcCancelPublished"),
      REFUND.slice(0, 1),
      REFUND[1],
      REFUND.slice(2),
    ],
    [
      "Released after BtcCancelPublished",
      state("Released", "BtcCancelPublished"),
      REFUND.slice(0, 1),
      REFUND[1],
      REFUND.slice(2),
    ],
    ["BtcCancelled", state("BtcCancelled"), REFUND.slice(0, 2), REFUND[2], []],
    [
      "BtcRefundPublished",
      state("BtcRefundPublished"),
      REFUND.slice(0, 2),
      REFUND[2],
      [],
    ],
    ["BtcRefunded", state("BtcRefunded"), REFUND, null, []],
    [
      "BtcPartialRefundPublished",
      state("BtcPartialRefundPublished"),
      REFUND.slice(0, 2),
      REFUND[2],
      PARTIAL.slice(3),
    ],
    [
      "BtcPartiallyRefunded",
      state("BtcPartiallyRefunded"),
      REFUND,
      PARTIAL[3],
      PARTIAL.slice(4),
    ],
    [
      "deposit wait, 144 blocks left",
      depositWait(144),
      REFUND,
      PARTIAL[3],
      PARTIAL.slice(4),
    ],
    [
      "deposit wait, 1 block left",
      depositWait(1),
      REFUND,
      PARTIAL[3],
      PARTIAL.slice(4),
    ],
    [
      "deposit wait, no blocks left",
      depositWait(0),
      PARTIAL.slice(0, 4),
      PARTIAL[4],
      [],
    ],
    [
      "BtcAmnestyPublished",
      state("BtcAmnestyPublished"),
      PARTIAL.slice(0, 4),
      PARTIAL[4],
      [],
    ],
    ["BtcAmnestyReceived", state("BtcAmnestyReceived"), PARTIAL, null, []],
    [
      "BtcWithholdPublished",
      state("BtcWithholdPublished"),
      REFUND,
      WITHHOLD[3],
      [],
    ],
    ["BtcWithheld", state("BtcWithheld"), WITHHOLD, null, []],
    [
      "BtcMercyPublished",
      state("BtcMercyPublished"),
      WITHHOLD,
      "Seller returns the deposit",
      [],
    ],
    [
      "BtcMercyConfirmed",
      state("BtcMercyConfirmed"),
      [...WITHHOLD, "Seller returns the deposit"],
      null,
      [],
    ],
    [
      "BtcEarlyRefundPublished",
      state("BtcEarlyRefundPublished"),
      [],
      "Seller refunds Bitcoin",
      [],
    ],
    [
      "BtcEarlyRefunded",
      state("BtcEarlyRefunded"),
      ["Seller refunds Bitcoin"],
      null,
      [],
    ],
    [
      "BtcPunished",
      state("BtcPunished"),
      PUNISHED.done,
      PUNISHED.current,
      PUNISHED.remaining,
    ],
    [
      "AttemptingCooperativeRedeem",
      state("AttemptingCooperativeRedeem"),
      PUNISHED.done,
      PUNISHED.current,
      PUNISHED.remaining,
    ],
    [
      "CooperativeRedeemAccepted",
      state("CooperativeRedeemAccepted"),
      PUNISHED.done,
      PUNISHED.current,
      PUNISHED.remaining,
    ],
    [
      "CooperativeRedeemRejected",
      state("CooperativeRedeemRejected"),
      PUNISHED.done,
      PUNISHED.current,
      PUNISHED.remaining,
    ],
  ])("draws the legs for %s", (_name, swap, done, current, remaining) => {
    const progress = swapSteps(swap);
    if (progress == null) throw new Error("No steps");
    const labels = progress.steps.map((step) => step.label);
    expect({
      done: labels.slice(0, progress.active),
      current: labels[progress.active] ?? null,
      remaining: labels.slice(progress.active + 1),
    }).toEqual({ done, current, remaining });
  });

  it.each<[EventType, string[]]>([
    ["BtcWithheld", ["Seller withholds the deposit"]],
    ["BtcPunished", ["Seller takes the Bitcoin"]],
    ["EncryptedSignatureSent", []],
    ["BtcRefundPublished", []],
    ["WaitingForEarnestDepositTimelockExpiration", []],
    ["BtcEarlyRefundPublished", []],
  ])("marks the loss legs of %s", (type, losses) => {
    expect(
      swapSteps(state(type))!
        .steps.filter((step) => step.loss)
        .map((step) => step.label),
    ).toEqual(losses);
  });
});
