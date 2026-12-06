import { Box, Button, CircularProgress, Typography } from "@mui/material";
import { useState } from "react";
import { useCycle } from "@/shared/lib/useCycle";
import { WalletSetupRoute } from "gui-shared/models";
import { WizardFrame } from "./walletWizardFrameViews";

export function SetupPreparing({
  step,
  route,
}: {
  step: number;
  route: WalletSetupRoute | null;
}) {
  return (
    <WizardFrame
      screenTestId="setup-screen-preparing"
      step={step}
      route={route}
      help={false}
    >
      <Box
        role="status"
        sx={{ flex: 1, display: "grid", placeItems: "center" }}
      >
        <CircularProgress size={36} aria-label="Preparing wallet setup…" />
      </Box>
    </WizardFrame>
  );
}

export const OPENING_PHRASES = [
  "Opening wallet…",
  "Counting satoshis on our fingers…",
  "Asking the blockchain how its day was…",
  "Looking under the couch for sats…",
  "Teaching Bitcoin to speak Monero…",
  "Untangling a very long chain…",
  "Bribing the mempool with snacks…",
  "Polishing every single coin…",
  "Convincing the swaps to line up…",
  "Making coffee, the blocks take ten minutes anyway…",
  "Reminding the keys who they belong to…",
  "Waking up the hamsters in the node…",
  "Checking that 21 million is still 21 million…",
  "Whispering to the private keys…",
  "Rolling the dice we rolled earlier, again…",
  "Herding UTXOs into one corner…",
  "Asking Satoshi for directions…",
  "Stacking blocks very carefully…",
  "Proving nothing, with zero knowledge…",
  "Pretending this is all very difficult…",
];
const PHRASE_INTERVAL_MS = 5000;
const PHRASE_FADE_MS = 400;

export function WalletSetupProgress({ route }: { route: WalletSetupRoute }) {
  return (
    <WizardFrame
      screenTestId="setup-screen-progress"
      step={2}
      route={route}
      help={false}
      main={
        <Button variant="contained" disabled>
          Opening…
        </Button>
      }
    >
      <Box
        role="status"
        sx={{
          flex: 1,
          display: "grid",
          placeContent: "center",
          justifyItems: "center",
          gap: 1.5,
        }}
      >
        <CircularProgress size={36} />
        <Typography
          sx={{
            position: "absolute",
            width: "1px",
            height: "1px",
            overflow: "hidden",
            clipPath: "inset(50%)",
          }}
        >
          Opening wallet…
        </Typography>
        <OpeningPhrase />
      </Box>
    </WizardFrame>
  );
}

function OpeningPhrase() {
  const index = useCycle(OPENING_PHRASES.length, PHRASE_INTERVAL_MS);
  const [changed, setChanged] = useState(false);
  if (index !== 0 && !changed) setChanged(true);
  const fade = (PHRASE_FADE_MS / PHRASE_INTERVAL_MS) * 100;

  return (
    <Typography
      key={index}
      aria-hidden
      color="text.secondary"
      data-testid="setup-opening-phrase"
      sx={{
        textAlign: "center",
        animation: `${changed ? "setup-phrase-in-out" : "setup-phrase-out"} ${PHRASE_INTERVAL_MS}ms ease forwards`,
        "@keyframes setup-phrase-in-out": {
          "0%": { opacity: 0 },
          [`${fade}%, ${100 - fade}%`]: { opacity: 1 },
          "100%": { opacity: 0 },
        },
        "@keyframes setup-phrase-out": {
          [`0%, ${100 - fade}%`]: { opacity: 1 },
          "100%": { opacity: 0 },
        },
        "@media (prefers-reduced-motion: reduce)": { animation: "none" },
      }}
    >
      {OPENING_PHRASES[index]}
    </Typography>
  );
}
