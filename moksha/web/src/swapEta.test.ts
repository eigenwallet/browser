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

describe("estimateSwapEtaMinutes", () => {
  it("budgets the whole swap before the Bitcoin lock confirms", () => {
    expect(estimateSwapEtaMinutes({ type: "SwapSetupInflight" } as never)).toBe(
      40,
    );
    expect(
      estimateSwapEtaMinutes({
        type: "BtcLockTxInMempool",
        content: { btc_lock_txid: "lock", btc_lock_confirmations: 0 },
      } as TauriSwapProgressEvent),
    ).toBe(40);
  });

  it("drops the Bitcoin lock stage once it has a confirmation", () => {
    expect(
      estimateSwapEtaMinutes({
        type: "BtcLockTxInMempool",
        content: { btc_lock_txid: "lock", btc_lock_confirmations: 1 },
      } as TauriSwapProgressEvent),
    ).toBe(30);
    expect(
      estimateSwapEtaMinutes({
        type: "VerifyingXmrLockTx",
        content: { xmr_lock_txid: "lock" },
      } as TauriSwapProgressEvent),
    ).toBe(30);
  });

  it("scales the Monero lock stage by its confirmations", () => {
    expect(estimateSwapEtaMinutes(xmrLock(undefined))).toBe(30);
    expect(estimateSwapEtaMinutes(xmrLock(0))).toBe(30);
    expect(estimateSwapEtaMinutes(xmrLock(5))).toBe(20);
    expect(estimateSwapEtaMinutes(xmrLock(10))).toBe(10);
    expect(estimateSwapEtaMinutes(xmrLock(12))).toBe(10);
  });

  it("leaves only the redeem stages after the Monero lock is confirmed", () => {
    expect(
      estimateSwapEtaMinutes({ type: "EncryptedSignatureSent" } as never),
    ).toBe(ETA_MINUTES.makerRedeem + ETA_MINUTES.xmrRedeem);
    expect(
      estimateSwapEtaMinutes({
        type: "WaitingForXmrConfirmationsBeforeRedeem",
        content: {
          xmr_lock_txid: "lock",
          xmr_lock_tx_confirmations: 5,
          xmr_lock_tx_target_confirmations: 10,
        },
      } as TauriSwapProgressEvent),
    ).toBe(15);
    for (const type of ["ConstructingMoneroRedeem", "PublishingMoneroRedeem"]) {
      expect(estimateSwapEtaMinutes({ type } as never)).toBe(5);
    }
    expect(
      estimateSwapEtaMinutes({ type: "XmrRedeemPublished" } as never),
    ).toBe(2);
    for (const type of [
      "BtcLockPublishInflight",
      "RetrievingMoneroBlockheight",
    ]) {
      expect(estimateSwapEtaMinutes({ type } as never)).toBe(40);
    }
  });

  it("gives no estimate off the happy path or once the swap is over", () => {
    for (const type of [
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
    ]) {
      expect(estimateSwapEtaMinutes({ type } as never)).toBeNull();
    }
    expect(estimateSwapEtaMinutes(null)).toBeNull();
  });
});
