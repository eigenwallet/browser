import { Box } from "@mui/material";
import type { SwapStartStep, SwapState } from "gui-shared/models";
import { useEffect, useState, type ReactNode } from "react";

const LABEL_MS = 6_000;

export type SwapSetupPhase = "preparing" | "negotiating" | "accepted";

export function swapSetupPhase(
  step: SwapStartStep | undefined,
  state: SwapState | null,
): SwapSetupPhase {
  if (
    step?.type === "Run" ||
    (step?.type === "Approve" && step.content.answer === true)
  )
    return "accepted";
  return step?.type === "Approve" || state?.curr.type === "SwapSetupInflight"
    ? "negotiating"
    : "preparing";
}

function labels(phase: SwapSetupPhase, amount: ReactNode): ReactNode[] {
  const forAmount = amount != null && <> for {amount}</>;
  switch (phase) {
    case "preparing":
      return [
        "Getting your swap ready",
        "Preparing to ask the maker for an offer",
        "Starting the swap",
      ];
    case "negotiating":
      return [
        <>Asking the maker how much Monero you get{forAmount}</>,
        <>Waiting for the maker&apos;s offer{forAmount}</>,
        "Setting up the swap with the maker",
      ];
    case "accepted":
      return [
        "Starting the swap",
        "You accepted the offer",
        "Preparing to lock your Bitcoin",
      ];
  }
}

export default function SwapSetupLabel({
  phase,
  amount,
}: {
  phase: SwapSetupPhase;
  amount?: ReactNode;
}) {
  return <CyclingLabel key={phase} labels={labels(phase, amount)} />;
}

export function CyclingLabel({ labels }: { labels: ReactNode[] }) {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setIndex((i) => i + 1), LABEL_MS);
    return () => clearInterval(timer);
  }, []);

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
        {labels[index % labels.length]}
      </Box>
    </Box>
  );
}
