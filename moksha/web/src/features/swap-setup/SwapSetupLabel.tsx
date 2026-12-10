import { Box } from "@mui/material";
import type { SwapStartStep } from "gui-shared/models";
import type { ReactNode } from "react";
import { useCycle } from "@/shared/lib/useCycle";

const LABEL_MS = 6_000;

export type SwapSetupPhase = "preparing" | "accepted";

export function swapSetupPhase(
  step: SwapStartStep | undefined,
): SwapSetupPhase {
  return step?.type === "Run" ||
    (step?.type === "Approve" && step.content.answer === true)
    ? "accepted"
    : "preparing";
}

function labels(phase: SwapSetupPhase): ReactNode[] {
  switch (phase) {
    case "preparing":
      return [
        "Getting your swap ready",
        "Connecting to the maker",
        "Starting the swap",
      ];
    case "accepted":
      return [
        "Starting the swap",
        "You accepted the final offer",
        "Preparing to lock your Bitcoin",
      ];
  }
}

export default function SwapSetupLabel({ phase }: { phase: SwapSetupPhase }) {
  return <CyclingLabel key={phase} labels={labels(phase)} />;
}

export function CyclingLabel({ labels }: { labels: ReactNode[] }) {
  const index = useCycle(labels.length, LABEL_MS);

  return (
    <Box
      sx={{
        minHeight: "3em",
        lineHeight: 1.5,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Box
        key={index}
        sx={{
          animation: `swap-setup-label ${LABEL_MS}ms ease-in-out`,
          "@keyframes swap-setup-label": {
            "0%, 100%": { opacity: 0.4 },
            "15%, 85%": { opacity: 1 },
          },
          "@media (prefers-reduced-motion: reduce)": { animation: "none" },
        }}
      >
        {labels[index]}
      </Box>
    </Box>
  );
}
