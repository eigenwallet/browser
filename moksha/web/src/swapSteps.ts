import type { SwapState, TauriSwapProgressEvent } from "gui-shared/models";
import { isDriverEvent } from "./browserSwapsSlice";

export interface SwapStep {
  label: string;
  asset: "BTC" | "XMR";
  loss?: true;
}

export interface SwapSteps {
  steps: readonly SwapStep[];
  active: number;
}

export const SWAP_RUN_STEPS: readonly SwapStep[] = [
  { label: "You lock Bitcoin", asset: "BTC" },
  { label: "Seller locks Monero", asset: "XMR" },
  { label: "Seller redeems Bitcoin", asset: "BTC" },
  { label: "You redeem Monero", asset: "XMR" },
];

const TIMELOCK: SwapStep = { label: "Timelock expires", asset: "BTC" };
const CANCEL: SwapStep = { label: "You cancel the swap", asset: "BTC" };
const REFUND: SwapStep = { label: "You refund Bitcoin", asset: "BTC" };
const WITHHOLD: SwapStep = {
  label: "Seller withholds the deposit",
  asset: "BTC",
  loss: true,
};

export const REFUND_STEPS: readonly SwapStep[] = [TIMELOCK, CANCEL, REFUND];

export const PARTIAL_REFUND_STEPS: readonly SwapStep[] = [
  TIMELOCK,
  CANCEL,
  REFUND,
  { label: "Deposit timelock expires", asset: "BTC" },
  { label: "You reclaim the deposit", asset: "BTC" },
];

export const WITHHELD_STEPS: readonly SwapStep[] = [
  TIMELOCK,
  CANCEL,
  REFUND,
  WITHHOLD,
];

export const MERCY_STEPS: readonly SwapStep[] = [
  TIMELOCK,
  CANCEL,
  REFUND,
  WITHHOLD,
  { label: "Seller returns the deposit", asset: "BTC" },
];

export const EARLY_REFUND_STEPS: readonly SwapStep[] = [
  { label: "Seller refunds Bitcoin", asset: "BTC" },
];

export const PUNISHED_STEPS: readonly SwapStep[] = [
  TIMELOCK,
  CANCEL,
  { label: "Seller takes the Bitcoin", asset: "BTC", loss: true },
  { label: "You ask for the Monero", asset: "XMR" },
];

export function swapSteps(state: SwapState | null): SwapSteps | null {
  if (state == null) return null;
  const event = isDriverEvent(state.curr) ? state.prev : state.curr;
  if (event == null || isDriverEvent(event)) return null;
  return stepsOf(event);
}

function at(steps: readonly SwapStep[], active: number): SwapSteps {
  return { steps, active };
}

function stepsOf(event: TauriSwapProgressEvent): SwapSteps | null {
  switch (event.type) {
    case "Resuming":
    case "Released":
      return null;

    case "CheckingMoneroNodeConnectivity":
    case "ReceivedQuote":
    case "WaitingForBtcDeposit":
    case "SwapSetupInflight":
    case "RetrievingMoneroBlockheight":
    case "BtcLockPublishInflight":
    case "BtcLockTxInMempool":
      return at(SWAP_RUN_STEPS, 0);
    case "VerifyingXmrLockTx":
    case "XmrLockTxInMempool":
      return at(SWAP_RUN_STEPS, 1);
    case "InflightEncSig":
    case "EncryptedSignatureSent":
      return at(SWAP_RUN_STEPS, 2);
    case "WaitingForXmrConfirmationsBeforeRedeem":
    case "ConstructingMoneroRedeem":
    case "PublishingMoneroRedeem":
    case "XmrRedeemPublished":
      return at(SWAP_RUN_STEPS, 3);
    case "XmrRedeemed":
      return at(SWAP_RUN_STEPS, 4);

    case "WaitingForCancelTimelockExpiration":
      return at(REFUND_STEPS, 0);
    case "CancelTimelockExpired":
    case "BtcCancelPublished":
      return at(REFUND_STEPS, 1);
    case "BtcCancelled":
    case "BtcRefundPublished":
      return at(REFUND_STEPS, 2);
    case "BtcRefunded":
      return at(REFUND_STEPS, 3);

    case "BtcPartialRefundPublished":
      return at(PARTIAL_REFUND_STEPS, 2);
    case "BtcPartiallyRefunded":
      return at(PARTIAL_REFUND_STEPS, 3);
    case "WaitingForEarnestDepositTimelockExpiration":
      return at(
        PARTIAL_REFUND_STEPS,
        event.content.blocks_until_expiry === 0 ? 4 : 3,
      );
    case "BtcAmnestyPublished":
      return at(PARTIAL_REFUND_STEPS, 4);
    case "BtcAmnestyReceived":
      return at(PARTIAL_REFUND_STEPS, 5);

    case "BtcWithholdPublished":
      return at(WITHHELD_STEPS, 3);
    case "BtcWithheld":
      return at(WITHHELD_STEPS, 4);
    case "BtcMercyPublished":
      return at(MERCY_STEPS, 4);
    case "BtcMercyConfirmed":
      return at(MERCY_STEPS, 5);

    case "BtcEarlyRefundPublished":
      return at(EARLY_REFUND_STEPS, 0);
    case "BtcEarlyRefunded":
      return at(EARLY_REFUND_STEPS, 1);

    case "BtcPunished":
    case "AttemptingCooperativeRedeem":
    case "CooperativeRedeemAccepted":
    case "CooperativeRedeemRejected":
      return at(PUNISHED_STEPS, 3);
  }
}
