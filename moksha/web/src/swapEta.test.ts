import type { TauriSwapProgressEvent } from "gui-shared/models";
import { describe, expect, it } from "vitest";
import { ETA_MINUTES, estimateSwapEtaMinutes } from "./swapEta";

function xmrLock(
  confirmations: number | undefined,
  target = 10,
): TauriSwapProgressEvent {
  return {
    type: "XmrLockTxInMempool",
    content: {
      xmr_lock_txid: "lock",
      xmr_lock_tx_confirmations: confirmations,
      xmr_lock_tx_target_confirmations: target,
    },
  } as TauriSwapProgressEvent;
}

function btcLock(confirmations: number): TauriSwapProgressEvent {
  return {
    type: "BtcLockTxInMempool",
    content: { btc_lock_txid: "lock", btc_lock_confirmations: confirmations },
  } as TauriSwapProgressEvent;
}

const bare = (type: string) => ({ type }) as never;

describe("estimateSwapEtaMinutes", () => {
  it.each<[string, TauriSwapProgressEvent | null, number | null]>([
    ["SwapSetupInflight", bare("SwapSetupInflight"), 40],
    ["BtcLockPublishInflight", bare("BtcLockPublishInflight"), 40],
    ["RetrievingMoneroBlockheight", bare("RetrievingMoneroBlockheight"), 40],
    ["unconfirmed Bitcoin lock", btcLock(0), 40],
    ["confirmed Bitcoin lock", btcLock(1), 30],
    [
      "VerifyingXmrLockTx",
      {
        type: "VerifyingXmrLockTx",
        content: { xmr_lock_txid: "lock" },
      } as TauriSwapProgressEvent,
      30,
    ],
    ["Monero lock, unknown confirmations", xmrLock(undefined), 30],
    ["Monero lock, 0 of 10", xmrLock(0), 30],
    ["Monero lock, 5 of 10", xmrLock(5), 20],
    ["Monero lock, 10 of 10", xmrLock(10), 10],
    ["Monero lock, 12 of 10", xmrLock(12), 10],
    [
      "EncryptedSignatureSent",
      bare("EncryptedSignatureSent"),
      ETA_MINUTES.makerRedeem + ETA_MINUTES.xmrRedeem,
    ],
    [
      "WaitingForXmrConfirmationsBeforeRedeem",
      {
        type: "WaitingForXmrConfirmationsBeforeRedeem",
        content: {
          xmr_lock_txid: "lock",
          xmr_lock_tx_confirmations: 5,
          xmr_lock_tx_target_confirmations: 10,
        },
      } as TauriSwapProgressEvent,
      15,
    ],
    ["ConstructingMoneroRedeem", bare("ConstructingMoneroRedeem"), 5],
    ["PublishingMoneroRedeem", bare("PublishingMoneroRedeem"), 5],
    ["XmrRedeemPublished", bare("XmrRedeemPublished"), 2],
    ...[
      "CancelTimelockExpired",
      "BtcCancelPublished",
      "BtcCancelled",
      "BtcRefundPublished",
      "BtcRefunded",
      "BtcPunished",
      "AttemptingCooperativeRedeem",
      "CooperativeRedeemRejected",
      "BtcWithheld",
      "XmrRedeemed",
      "Released",
      "Resuming",
    ].map((type): [string, TauriSwapProgressEvent, null] => [
      type,
      bare(type),
      null,
    ]),
    ["no progress", null, null],
  ])("estimates %s", (_name, event, minutes) => {
    expect(estimateSwapEtaMinutes(event)).toBe(minutes);
  });
});
