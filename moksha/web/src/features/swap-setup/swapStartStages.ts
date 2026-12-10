import type { SwapSetupProgress, SwapStartProgress } from "gui-shared/models";

export const SWAP_START_STAGES = [
  { id: "Starting", label: "Start the swap" },
  { id: "ConnectingMoneroNode", label: "Connect to the Monero node" },
  { id: "EstimatingBitcoinFee", label: "Estimate the Bitcoin network fee" },
  { id: "ConnectingMaker", label: "Connect to the maker" },
  { id: "CheckingMoneroNode", label: "Check the Monero node" },
  {
    id: "RequestingMoneroAmount",
    label: "Negotiate Monero amount",
  },
  { id: "ExchangingKeys", label: "Exchange keys with the maker" },
  {
    id: "BuildingLockTransaction",
    label: "Build the Bitcoin lock transaction",
  },
  { id: "ExchangingSignatures", label: "Exchange the refund signatures" },
  { id: "Offer", label: "Show you the offer" },
] as const satisfies readonly { id: SwapStartStageId; label: string }[];

type SwapStartStage = (typeof SWAP_START_STAGES)[number];

type MissingStage = Exclude<SwapStartStageId, SwapStartStage["id"]>;
true satisfies [MissingStage] extends [never] ? true : MissingStage;

type ReportedSwapStartStageId =
  Exclude<SwapStartProgress["type"], "SwapSetup"> | `${SwapSetupProgress}`;

type SwapStartStageId = ReportedSwapStartStageId | "Starting" | "Offer";

function swapStartStageId(
  progress: SwapStartProgress | null,
): SwapStartStageId {
  if (progress == null) return "Starting";
  return progress.type === "SwapSetup" ? progress.content : progress.type;
}

export function swapStartStageIndex(
  progress: SwapStartProgress | null,
): number {
  const id = swapStartStageId(progress);
  return SWAP_START_STAGES.findIndex((stage) => stage.id === id);
}
