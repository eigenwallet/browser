import { deploymentMaker } from "@/shared/lib/siteMaker";
import { createSelector } from "@reduxjs/toolkit";
import {
  ConnectionStatus,
  SwapDriverPhase,
  isPendingLockBitcoinApprovalEvent,
  type BidQuote,
  type PendingLockBitcoinApprovalRequest,
  type ResumableSwap,
} from "gui-shared/models";
import { exhaustiveGuard } from "gui-shared/utils";
import {
  selectPreRunStartFlow,
  selectSwapDrivers,
  type BrowserStartFlow,
  type BrowserSwapDriver,
} from "@/state/swapsSlice";
import type { BrowserRootState } from "@/state/store";
import { selectWalletOpen } from "@/state/walletSlice";
import { selectResumableSwaps } from "@/state/historySlice";
import {
  selectMakerSubscription,
  selectNextRedialAttemptAtMs,
  selectQuotes,
} from "@/state/makerSlice";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";

export type MakerOfferView =
  | { type: "idle" }
  | { type: "subscribing" }
  | { type: "failed"; error: string }
  | { type: "subscribed" }
  | { type: "dialing" }
  | { type: "disconnected"; nextAttemptAtMs: number | null }
  | { type: "requesting" }
  | { type: "starting"; flow: BrowserStartFlow }
  | { type: "approving"; flow: BrowserStartFlow }
  | { type: "quoted"; quote: BidQuote };

export type SwapCardAction =
  | { type: "none" }
  | { type: "cancel"; stopping: boolean }
  | { type: "dismiss"; label: "Done" | "Dismiss" | "Archive error" };

export function selectSwapCardAction(
  driver: BrowserSwapDriver | null,
): SwapCardAction {
  const terminal = driver?.terminal;
  if (terminal?.type === "Completed") {
    return { type: "dismiss", label: "Done" };
  }
  if (terminal?.type === "Cancelled") {
    return { type: "dismiss", label: "Dismiss" };
  }
  if (terminal?.type === "Failed") {
    return { type: "dismiss", label: "Archive error" };
  }
  if (driver?.phase == null) {
    return { type: "none" };
  }

  return {
    type: "cancel",
    stopping: driver.phase === SwapDriverPhase.Stopping,
  };
}

export const selectVisibleResumableSwaps = createSelector(
  [(state: BrowserRootState) => selectResumableSwaps(state), selectSwapDrivers],
  (resumable, drivers): ResumableSwap[] =>
    resumable.filter((entry) => {
      if (entry.type === "Blocked") {
        return true;
      }

      return drivers[entry.content.swap_id]?.phase == null;
    }),
);

export function selectPendingLockBitcoinApproval(
  state: BrowserRootState,
  swapId: string,
): PendingLockBitcoinApprovalRequest | null {
  return (
    Object.values(state.rpc.state.approvalRequests).find(
      (request): request is PendingLockBitcoinApprovalRequest =>
        isPendingLockBitcoinApprovalEvent(request) &&
        request.request.content.swap_id === swapId,
    ) ?? null
  );
}

export const selectMakerOfferView = createSelector(
  [
    selectPreRunStartFlow,
    selectWalletOpen,
    selectMakerSubscription,
    selectQuotes,
    (state: BrowserRootState) => state.p2p.connectionStatus,
    selectNextRedialAttemptAtMs,
  ],
  (
    startFlow,
    walletOpen,
    subscription,
    quotes,
    connectionStatus,
    nextRedialAttemptAtMs,
  ): MakerOfferView => {
    if (startFlow?.request.step.type === "Starting") {
      return { type: "starting", flow: startFlow };
    }
    if (startFlow?.request.step.type === "Approve") {
      return { type: "approving", flow: startFlow };
    }

    const maker = deploymentMaker(BUILD_NETWORK).address;
    if (maker === "" || !walletOpen) {
      return { type: "idle" };
    }

    if (subscription == null || subscription.maker !== maker) {
      return { type: "idle" };
    }

    if (subscription.type === "requested") {
      return { type: "subscribing" };
    }

    if (subscription.type === "failed") {
      return { type: "failed", error: subscription.error };
    }

    const quote = quotes[subscription.peer_id];
    if (quote != null) {
      return { type: "quoted", quote };
    }

    const connection = connectionStatus[subscription.peer_id];
    if (connection == null) {
      return { type: "subscribed" };
    }

    switch (connection) {
      case ConnectionStatus.Connected:
        return { type: "requesting" };
      case ConnectionStatus.Dialing:
        return { type: "dialing" };
      case ConnectionStatus.Disconnected:
        return {
          type: "disconnected",
          nextAttemptAtMs: nextRedialAttemptAtMs[subscription.peer_id] ?? null,
        };
      default:
        return exhaustiveGuard(connection);
    }
  },
);
