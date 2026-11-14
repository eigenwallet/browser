import {
  BobStateName,
  bobStateNameToHumanReadable,
  haveFundsBeenLocked,
  isBobStateNameRunningSwap,
  type ResumableSwap,
  type TauriSwapProgressEvent,
} from "gui-shared/models";
import { isDriverEvent, type BrowserSwapDriver } from "./browserSwapsSlice";

export interface OpenSwap {
  swapId: string;
  running: boolean;
  step: string;
}

export function openSwapsLabel(openSwaps: OpenSwap[]): string {
  const running = openSwaps.filter((swap) => swap.running).length;
  const count =
    openSwaps.length === 1 ? "One swap" : `${openSwaps.length} swaps`;
  if (running === openSwaps.length) return `${count} running`;
  if (running === 0) return `${count} stopped`;
  return `${openSwaps.length} open swaps`;
}

function xmrLockStep(
  confirmations: number | undefined,
  target: number,
): string {
  if (confirmations === undefined) return "Waiting for the Monero lock";
  return `Monero lock, ${confirmations} of ${target} confirmations`;
}

function runningStep(event: TauriSwapProgressEvent): string {
  switch (event.type) {
    case "Resuming":
      return "Resuming";
    case "CheckingMoneroNodeConnectivity":
    case "ReceivedQuote":
    case "WaitingForBtcDeposit":
    case "SwapSetupInflight":
    case "RetrievingMoneroBlockheight":
      return "Starting";
    case "BtcLockPublishInflight":
      return "Publishing the Bitcoin lock";
    case "BtcLockTxInMempool":
      return "Waiting for the Bitcoin lock";
    case "VerifyingXmrLockTx":
      return "Verifying the Monero lock";
    case "XmrLockTxInMempool":
    case "WaitingForXmrConfirmationsBeforeRedeem":
      return xmrLockStep(
        event.content.xmr_lock_tx_confirmations,
        event.content.xmr_lock_tx_target_confirmations,
      );
    case "InflightEncSig":
    case "EncryptedSignatureSent":
      return "Waiting for the maker to redeem";
    case "ConstructingMoneroRedeem":
    case "PublishingMoneroRedeem":
    case "XmrRedeemPublished":
      return "Redeeming the Monero";
    case "XmrRedeemed":
    case "Released":
      return "Finishing";
    case "WaitingForCancelTimelockExpiration":
    case "WaitingForEarnestDepositTimelockExpiration":
      return "Waiting for a time lock";
    case "CancelTimelockExpired":
    case "BtcCancelPublished":
    case "BtcCancelled":
    case "BtcEarlyRefundPublished":
    case "BtcRefundPublished":
    case "BtcPartialRefundPublished":
    case "BtcAmnestyPublished":
    case "BtcEarlyRefunded":
    case "BtcRefunded":
    case "BtcPartiallyRefunded":
    case "BtcAmnestyReceived":
    case "BtcWithholdPublished":
    case "BtcWithheld":
    case "BtcMercyPublished":
    case "BtcMercyConfirmed":
      return "Refunding the Bitcoin";
    case "BtcPunished":
    case "AttemptingCooperativeRedeem":
    case "CooperativeRedeemAccepted":
    case "CooperativeRedeemRejected":
      return "Trying a cooperative redeem";
  }
}

const NOT_COUNTED_EVENTS = new Set<TauriSwapProgressEvent["type"]>([
  "BtcPunished",
  "AttemptingCooperativeRedeem",
  "CooperativeRedeemRejected",
]);

const NOT_COUNTED_STATE_NAMES = new Set(["btc is punished"]);

export function selectOpenSwaps({
  drivers,
  progress,
  resumableSwaps,
}: {
  drivers: Record<string, BrowserSwapDriver>;
  progress: Record<
    string,
    { curr: TauriSwapProgressEvent; prev?: TauriSwapProgressEvent | null }
  >;
  resumableSwaps: ResumableSwap[];
}): OpenSwap[] {
  const open: OpenSwap[] = [];

  for (const [swapId, driver] of Object.entries(drivers)) {
    const swap = progress[swapId];
    const event =
      swap != null && isDriverEvent(swap.curr)
        ? (swap.prev ?? swap.curr)
        : swap?.curr;
    const stored = resumableSwaps.find(
      (entry) => entry.type === "Ready" && entry.content.swap_id === swapId,
    );
    const storedHasCommittedFunds =
      stored?.type === "Ready" &&
      isBobStateNameRunningSwap(stored.content.state_name as BobStateName);
    if (
      driver.phase == null ||
      (event != null && NOT_COUNTED_EVENTS.has(event.type)) ||
      (!haveFundsBeenLocked(event) && !storedHasCommittedFunds)
    ) {
      continue;
    }
    open.push({
      swapId,
      running: true,
      step: event == null ? "Resuming" : runningStep(event),
    });
  }

  for (const entry of resumableSwaps) {
    if (entry.type !== "Ready") continue;
    const { swap_id, state_name } = entry.content;
    if (
      drivers[swap_id]?.phase != null ||
      NOT_COUNTED_STATE_NAMES.has(state_name) ||
      !isBobStateNameRunningSwap(state_name as BobStateName)
    ) {
      continue;
    }
    open.push({
      swapId: swap_id,
      running: false,
      step: bobStateNameToHumanReadable(state_name as BobStateName),
    });
  }

  return open;
}
