import SwapStepFrame from "@/features/swap/SwapStepFrame";

export default function SwapSetupStopped({ swapId }: { swapId: string }) {
  return (
    <SwapStepFrame
      testId={`swap-setup-stopped-${swapId}`}
      step={3}
      title="Swap offer"
      logsSwapId={swapId}
    >
      {null}
    </SwapStepFrame>
  );
}
