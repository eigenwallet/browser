import {
  Alert,
  Box,
  Button,
  Checkbox,
  FormControlLabel,
  Typography,
} from "@mui/material";
import { useEffect, useRef, useState } from "react";
import { BackupSeedStep } from "gui-shared/components";
import type { WalletSetupResponse } from "gui-shared/models";
import { WalletSetupRoute } from "gui-shared/models";
import { getSetupSeed } from "@/engine-client/engine";
import { StepHeading, WizardFrame } from "./walletWizardFrameViews";

export function BackupSeed({
  requestId,
  firstWalletSetup,
  pending,
  submitError,
  onAnswer,
}: {
  requestId: string;
  firstWalletSetup: boolean;
  pending: boolean;
  submitError: string | null;
  onAnswer: (response: WalletSetupResponse) => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const [seed, setSeed] = useState<string | null>(null);
  const [seedError, setSeedError] = useState<string | null>(null);
  useEffect(() => {
    let shown = true;
    getSetupSeed(requestId).then(
      (words) => {
        if (shown) setSeed(words);
      },
      (error: unknown) => {
        if (shown)
          setSeedError(error instanceof Error ? error.message : String(error));
      },
    );
    return () => {
      shown = false;
    };
  }, [requestId]);

  return (
    <BackupSeedPage
      seed={seed}
      firstWalletSetup={firstWalletSetup}
      confirmed={confirmed}
      pending={pending}
      submitError={submitError ?? seedError}
      onConfirmedChange={setConfirmed}
      onBack={() => onAnswer({ type: "BackupConfirmed", content: false })}
      onContinue={() => onAnswer({ type: "BackupConfirmed", content: true })}
    />
  );
}

export function BackupSeedPage({
  seed,
  firstWalletSetup,
  confirmed,
  pending,
  submitError,
  onConfirmedChange,
  onBack,
  onContinue,
}: {
  seed: string | null;
  firstWalletSetup: boolean;
  confirmed: boolean;
  pending: boolean;
  submitError: string | null;
  onConfirmedChange: (confirmed: boolean) => void;
  onBack: () => void;
  onContinue: () => void;
}) {
  const [revealed, setRevealed] = useState(firstWalletSetup);
  const confirmationRef = useRef<HTMLInputElement>(null);
  const seedLoaded = seed !== null;
  useEffect(() => {
    if (revealed && seedLoaded)
      confirmationRef.current?.focus({ preventScroll: true });
  }, [revealed, seedLoaded]);
  return (
    <WizardFrame
      screenTestId="setup-screen-backup"
      step={1}
      route={WalletSetupRoute.New}
      error={submitError}
      errorTestId="setup-submit-error"
      onBack={pending ? undefined : onBack}
      backTestId="setup-backup-import"
      main={
        <Button
          variant="contained"
          disabled={!confirmed || pending}
          data-testid="setup-backup-continue"
          onClick={onContinue}
        >
          Create wallet
        </Button>
      }
    >
      <StepHeading>Save your seed phrase</StepHeading>
      {seed === null ? (
        <Typography color="text.secondary" data-testid="setup-seed-loading">
          Reading the seed phrase from the engine
        </Typography>
      ) : (
        <BackupSeedStep
          seed={seed}
          initiallyRevealed={firstWalletSetup}
          confirmed={confirmed}
          onConfirmedChange={onConfirmedChange}
          showConfirmation={false}
          onReveal={() => setRevealed(true)}
          showDescription={false}
          warning={<SeedWarning firstWalletSetup={firstWalletSetup} />}
        />
      )}
      <FormControlLabel
        control={
          <Checkbox
            inputRef={confirmationRef}
            checked={confirmed}
            disabled={seed === null || !revealed || pending}
            onChange={(event) => onConfirmedChange(event.target.checked)}
          />
        }
        label="I have written down my seed phrase"
      />
    </WizardFrame>
  );
}

function SeedWarning({ firstWalletSetup }: { firstWalletSetup: boolean }) {
  return (
    <Alert severity="warning" icon={false} data-testid="seed-warning">
      <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
        <li>Write the words down, in this order.</li>
        <li>
          {firstWalletSetup
            ? "Without them, you cannot access unused deposits."
            : "If you lose them, you lose your funds."}
        </li>
        <li>Anyone with the words can take your funds. Never share them.</li>
      </Box>
    </Alert>
  );
}
