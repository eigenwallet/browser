export type SwapTutorialRecord =
  | { status: "pending" }
  | { status: "postponed"; showAfterMs: number }
  | { status: "finished" };

export const SWAP_TUTORIAL_POSTPONE_MS = 60 * 60 * 1000;

export function swapTutorialIsDue(
  record: SwapTutorialRecord,
  nowMs: number,
): boolean {
  switch (record.status) {
    case "pending":
      return true;
    case "postponed":
      return nowMs >= record.showAfterMs;
    case "finished":
      return false;
  }
}

export const SWAP_TUTORIAL_TARGETS = [
  "wallet",
  "amount",
  "monero-address",
  "start",
] as const;

export type SwapTutorialTarget = (typeof SWAP_TUTORIAL_TARGETS)[number];

export interface SwapTutorialStep {
  target: SwapTutorialTarget;
  title: string;
  text: string;
}

export const SWAP_TUTORIAL_STEPS: readonly SwapTutorialStep[] = [
  {
    target: "wallet",
    title: "Wallet",
    text: "The extension holds your Bitcoin. Swaps use this balance.",
  },
  {
    target: "amount",
    title: "You pay",
    text: "The amount includes the Bitcoin network fee.",
  },
  {
    target: "monero-address",
    title: "To this address",
    text: "This wallet holds only Bitcoin. Enter an address from your Monero wallet.",
  },
  {
    target: "start",
    title: "Swap BTC for XMR",
    text: "You see the final offer first. Bitcoin is locked only after you accept it.",
  },
];

export const WEBSITE_SWAP_TUTORIAL_STEPS: readonly SwapTutorialStep[] =
  SWAP_TUTORIAL_STEPS.filter((step) => step.target !== "monero-address").map(
    (step) =>
      step.target === "start"
        ? {
            ...step,
            title: "Continue in extension",
            text: "You enter your addresses and see the final offer in the extension. Bitcoin is locked only after you accept it.",
          }
        : step,
  );

const ANCHOR_ATTRIBUTE = "data-swap-tutorial";

export function swapTutorialAnchor(
  target: SwapTutorialTarget,
): Record<typeof ANCHOR_ATTRIBUTE, SwapTutorialTarget> {
  return { [ANCHOR_ATTRIBUTE]: target };
}

export function swapTutorialAnchorSelector(target: SwapTutorialTarget): string {
  return `[${ANCHOR_ATTRIBUTE}="${target}"]`;
}

export const SWAP_TUTORIAL_DESKTOP_MEDIA_QUERY =
  "(min-width: 600px) and (hover: hover) and (pointer: fine)";
