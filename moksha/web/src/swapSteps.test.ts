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

function view(type: EventType, content: object = {}) {
  const progress = swapSteps(state(type, null, content));
  if (progress == null) throw new Error(`No steps for ${type}`);
  const labels = progress.steps.map((step) => step.label);
  return {
    done: labels.slice(0, progress.active),
    current: labels[progress.active] ?? null,
    remaining: labels.slice(progress.active + 1),
  };
}

function lossLabels(type: EventType) {
  return swapSteps(state(type))!
    .steps.filter((step) => step.loss)
    .map((step) => step.label);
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

describe("swapSteps", () => {
  it("has no steps before the first protocol event", () => {
    expect(swapSteps(null)).toBeNull();
    expect(swapSteps(state("Resuming"))).toBeNull();
    expect(swapSteps(state("Released"))).toBeNull();
  });

  it("uses the protocol event before a driver event", () => {
    expect(swapSteps(state("Released", "BtcCancelPublished"))).toEqual(
      swapSteps(state("BtcCancelPublished")),
    );
    expect(swapSteps(state("Resuming", "Released"))).toBeNull();
  });

  it("walks the happy path one leg at a time", () => {
    expect(view("BtcLockTxInMempool")).toEqual({
      done: [],
      current: HAPPY[0],
      remaining: HAPPY.slice(1),
    });
    expect(view("XmrLockTxInMempool").current).toBe(HAPPY[1]);
    expect(view("EncryptedSignatureSent").current).toBe(HAPPY[2]);
    expect(view("XmrRedeemPublished").current).toBe(HAPPY[3]);
    expect(view("XmrRedeemed")).toEqual({
      done: HAPPY,
      current: null,
      remaining: [],
    });
  });

  it("waits for the cancel timelock before the cancel and the refund", () => {
    expect(view("WaitingForCancelTimelockExpiration")).toEqual({
      done: [],
      current: "Timelock expires",
      remaining: ["You cancel the swap", "You refund Bitcoin"],
    });
  });

  it("cancels, then refunds, on the refund path", () => {
    for (const type of [
      "CancelTimelockExpired",
      "BtcCancelPublished",
    ] as const) {
      expect(view(type)).toEqual({
        done: ["Timelock expires"],
        current: "You cancel the swap",
        remaining: ["You refund Bitcoin"],
      });
    }
    for (const type of ["BtcCancelled", "BtcRefundPublished"] as const) {
      expect(view(type)).toEqual({
        done: ["Timelock expires", "You cancel the swap"],
        current: "You refund Bitcoin",
        remaining: [],
      });
    }
    expect(view("BtcRefunded")).toEqual({
      done: REFUND,
      current: null,
      remaining: [],
    });
  });

  it("adds the deposit legs once the refund is partial", () => {
    expect(view("BtcPartialRefundPublished")).toEqual({
      done: REFUND.slice(0, 2),
      current: "You refund Bitcoin",
      remaining: ["Deposit timelock expires", "You reclaim the deposit"],
    });
    for (const step of [
      view("BtcPartiallyRefunded"),
      view("WaitingForEarnestDepositTimelockExpiration", {
        target_blocks: 144,
        blocks_until_expiry: 144,
      }),
      view("WaitingForEarnestDepositTimelockExpiration", {
        target_blocks: 144,
        blocks_until_expiry: 1,
      }),
    ]) {
      expect(step).toEqual({
        done: REFUND,
        current: "Deposit timelock expires",
        remaining: ["You reclaim the deposit"],
      });
    }
  });

  it("reclaims the deposit once its timelock has no blocks left", () => {
    expect(
      view("WaitingForEarnestDepositTimelockExpiration", {
        target_blocks: 144,
        blocks_until_expiry: 0,
      }),
    ).toEqual({
      done: PARTIAL.slice(0, 4),
      current: "You reclaim the deposit",
      remaining: [],
    });
  });

  it("reclaims the deposit by amnesty", () => {
    expect(view("BtcAmnestyPublished")).toEqual({
      done: PARTIAL.slice(0, 4),
      current: "You reclaim the deposit",
      remaining: [],
    });
    expect(view("BtcAmnestyReceived")).toEqual({
      done: PARTIAL,
      current: null,
      remaining: [],
    });
  });

  it("marks a withheld deposit as a loss", () => {
    expect(view("BtcWithholdPublished")).toEqual({
      done: REFUND,
      current: "Seller withholds the deposit",
      remaining: [],
    });
    expect(view("BtcWithheld").current).toBeNull();
    expect(lossLabels("BtcWithheld")).toEqual(["Seller withholds the deposit"]);
  });

  it("returns the deposit by mercy after a withhold", () => {
    expect(view("BtcMercyPublished")).toEqual({
      done: [...REFUND, "Seller withholds the deposit"],
      current: "Seller returns the deposit",
      remaining: [],
    });
    expect(view("BtcMercyConfirmed").current).toBeNull();
  });

  it("shows an early refund as the seller's one leg", () => {
    expect(view("BtcEarlyRefundPublished")).toEqual({
      done: [],
      current: "Seller refunds Bitcoin",
      remaining: [],
    });
    expect(view("BtcEarlyRefunded")).toEqual({
      done: ["Seller refunds Bitcoin"],
      current: null,
      remaining: [],
    });
  });

  it("asks for the Monero after a punish", () => {
    for (const type of [
      "BtcPunished",
      "AttemptingCooperativeRedeem",
      "CooperativeRedeemAccepted",
      "CooperativeRedeemRejected",
    ] as const) {
      expect(view(type)).toEqual({
        done: [
          "Timelock expires",
          "You cancel the swap",
          "Seller takes the Bitcoin",
        ],
        current: "You ask for the Monero",
        remaining: [],
      });
    }
    expect(lossLabels("BtcPunished")).toEqual(["Seller takes the Bitcoin"]);
  });

  it("marks no leg as a loss on the happy and refund paths", () => {
    for (const type of [
      "EncryptedSignatureSent",
      "BtcRefundPublished",
      "WaitingForEarnestDepositTimelockExpiration",
      "BtcEarlyRefundPublished",
    ] as const) {
      expect(lossLabels(type)).toEqual([]);
    }
  });
});
