import {
  BobStateName,
  haveFundsBeenLocked,
  isBobStateNameRunningSwap,
  type ResumableSwap,
  type TauriSwapProgressEvent,
} from "gui-shared/models";
import type { BrowserSwapDriver } from "./browserSwapsSlice";

export interface OpenSwap {
  swapId: string;
  running: boolean;
  stateName: string;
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
  progress: Record<string, { curr: TauriSwapProgressEvent }>;
  resumableSwaps: ResumableSwap[];
}): OpenSwap[] {
  const open: OpenSwap[] = [];

  for (const [swapId, driver] of Object.entries(drivers)) {
    const event = progress[swapId]?.curr;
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
    open.push({ swapId, running: true, stateName: event?.type ?? "Resuming" });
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
    open.push({ swapId: swap_id, running: false, stateName: state_name });
  }

  return open;
}
