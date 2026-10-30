import { Box, Checkbox, FormControlLabel, Typography } from "@mui/material";
import ActionableMonospaceTextBox from "#renderer/components/other/ActionableMonospaceTextBox.tsx";
import { RecoveryPhraseScamAlert } from "#renderer/components/other/RecoveryPhraseWarning.tsx";
import { useEffect, useRef, useState, type ReactNode } from "react";
import SeedPhraseDisplay from "./SeedPhraseDisplay";

export default function BackupSeedStep({
  seed,
  restoreHeight,
  confirmed,
  onConfirmedChange,
  warning = <RecoveryPhraseScamAlert />,
  showDescription = true,
  initiallyRevealed = false,
  showConfirmation = true,
  onReveal,
}: {
  seed: string;
  restoreHeight?: number;
  confirmed: boolean;
  onConfirmedChange: (confirmed: boolean) => void;
  warning?: ReactNode;
  showDescription?: boolean;
  initiallyRevealed?: boolean;
  showConfirmation?: boolean;
  onReveal?: () => void;
}) {
  const [seedRevealed, setSeedRevealed] = useState(initiallyRevealed);
  const confirmationRef = useRef<HTMLInputElement>(null);
  const what =
    restoreHeight == null ? "seed phrase" : "seed phrase and restore height";

  useEffect(() => {
    if (!seedRevealed) {
      return;
    }

    confirmationRef.current?.focus();
  }, [seedRevealed]);

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
      {warning}
      {showDescription && (
        <Typography variant="body2" color="text.secondary">
          Write down your {what}.{" "}
          {restoreHeight == null ? "It is" : "They are"} the only way to recover
          this wallet if you lose access to this device.
        </Typography>
      )}
      <SeedPhraseDisplay
        seed={seed}
        initiallyRevealed={initiallyRevealed}
        onReveal={() => {
          setSeedRevealed(true);
          onReveal?.();
        }}
        spoilerText="Reveal the seed phrase"
      />
      {restoreHeight != null && (
        <ActionableMonospaceTextBox
          content={restoreHeight.toString()}
          displayCopyIcon={true}
          enableQrCode={false}
        />
      )}
      {showConfirmation && (
        <FormControlLabel
          control={
            <Checkbox
              inputRef={confirmationRef}
              checked={confirmed}
              disabled={!seedRevealed}
              onChange={(e) => onConfirmedChange(e.target.checked)}
            />
          }
          label={`I have written down my ${what}`}
        />
      )}
    </Box>
  );
}
