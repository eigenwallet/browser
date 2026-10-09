import type { TauriSwapProgressEvent } from "gui-shared/models";

export const ETA_MINUTES = {
  btcLock: 10,
  xmrLock: 20,
  makerRedeem: 5,
  xmrRedeem: 5,
} as const;

const TOTAL_MINUTES =
  ETA_MINUTES.btcLock +
  ETA_MINUTES.xmrLock +
  ETA_MINUTES.makerRedeem +
  ETA_MINUTES.xmrRedeem;

function xmrLockRemaining(
  confirmations: number | undefined,
  target: number,
): number {
  if (!(target > 0)) {
    return ETA_MINUTES.xmrLock;
  }
  const done = Math.min(Math.max(confirmations ?? 0, 0), target) / target;
  return ETA_MINUTES.xmrLock * (1 - done);
}

export function estimateSwapEtaMinutes(
  event: TauriSwapProgressEvent | null,
): number | null {
  if (event == null) {
    return null;
  }

  let remaining: number;
  switch (event.type) {
    case "Resuming":
    case "ReceivedQuote":
    case "WaitingForBtcDeposit":
    case "SwapSetupInflight":
    case "CheckingMoneroNodeConnectivity":
    case "RetrievingMoneroBlockheight":
    case "BtcLockPublishInflight":
      remaining = TOTAL_MINUTES;
      break;
    case "BtcLockTxInMempool":
      remaining =
        (event.content.btc_lock_confirmations ?? 0) > 0
          ? TOTAL_MINUTES - ETA_MINUTES.btcLock
          : TOTAL_MINUTES;
      break;
    case "VerifyingXmrLockTx":
      remaining = TOTAL_MINUTES - ETA_MINUTES.btcLock;
      break;
    case "XmrLockTxInMempool":
      remaining =
        xmrLockRemaining(
          event.content.xmr_lock_tx_confirmations,
          event.content.xmr_lock_tx_target_confirmations,
        ) +
        ETA_MINUTES.makerRedeem +
        ETA_MINUTES.xmrRedeem;
      break;
    case "InflightEncSig":
    case "EncryptedSignatureSent":
      remaining = ETA_MINUTES.makerRedeem + ETA_MINUTES.xmrRedeem;
      break;
    case "WaitingForXmrConfirmationsBeforeRedeem":
      remaining =
        xmrLockRemaining(
          event.content.xmr_lock_tx_confirmations,
          event.content.xmr_lock_tx_target_confirmations,
        ) + ETA_MINUTES.xmrRedeem;
      break;
    case "ConstructingMoneroRedeem":
    case "PublishingMoneroRedeem":
      remaining = ETA_MINUTES.xmrRedeem;
      break;
    case "XmrRedeemPublished":
      remaining = 2;
      break;
    default:
      return null;
  }

  return Math.max(1, Math.ceil(remaining));
}
