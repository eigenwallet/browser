import { useBrowserSelector } from "@/state/store";
import { selectResumableSwaps } from "@/state/historySlice";
import { selectSwapDrivers, selectSwapProgresses } from "@/state/swapsSlice";
import { type OpenSwap, selectOpenSwaps } from "./openSwaps";

export function useOpenSwaps(): OpenSwap[] {
  const drivers = useBrowserSelector(selectSwapDrivers);
  const progress = useBrowserSelector(selectSwapProgresses);
  const resumableSwaps = useBrowserSelector(selectResumableSwaps);
  return selectOpenSwaps({ drivers, progress, resumableSwaps });
}
