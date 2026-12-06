import { selectWebsiteStartHeld } from "@/state/swapCardsSlice";
import { selectAnySwapDriverLive } from "@/state/swapsSlice";
import { useBrowserSelector } from "@/state/store";
import { type EngineState } from "@/engine-client/useEngine";
import { useWalletAutoSync } from "@/features/wallet/useWalletAutoSync";

export function WebsiteStartSync({ engine }: { engine: EngineState }) {
  const held = useBrowserSelector(selectWebsiteStartHeld);
  return held ? <HeldStartSync engine={engine} /> : null;
}

function HeldStartSync({ engine }: { engine: EngineState }) {
  const swapRunning = useBrowserSelector(selectAnySwapDriverLive);
  useWalletAutoSync({ engine, depositOpen: true, swapRunning });
  return null;
}
