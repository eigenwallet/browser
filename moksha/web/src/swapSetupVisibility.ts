export const NEW_SWAP_BUTTON_DELAY_MS = 10_000;

export type SwapSetupVisibility = "widget" | "hidden" | "new-swap-button";

export function swapSetupVisibility({
  settingUp,
  revealed,
  swapRunning,
  hiddenGeneration,
  offeredGeneration,
}: {
  settingUp: boolean;
  revealed: boolean;
  swapRunning: boolean;
  hiddenGeneration: number;
  offeredGeneration: number | null;
}): SwapSetupVisibility {
  if (settingUp) {
    return "hidden";
  }
  if (!swapRunning || hiddenGeneration === 0 || revealed) {
    return "widget";
  }
  if (offeredGeneration === hiddenGeneration) {
    return "new-swap-button";
  }
  return "hidden";
}

export function swapCardHidesSetup({
  startedHere,
  driverRunning,
  choosingOffer,
  awaitingDeposit,
}: {
  startedHere: boolean;
  driverRunning: boolean;
  choosingOffer: boolean;
  awaitingDeposit: boolean;
}): boolean {
  return startedHere || (driverRunning && !choosingOffer && !awaitingDeposit);
}
