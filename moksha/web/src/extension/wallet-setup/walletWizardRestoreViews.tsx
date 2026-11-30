import { Box, Button, TextField, Typography } from "@mui/material";
import { UploadFileOutlined } from "@mui/icons-material";
import { useEffect, useRef, useState } from "react";
import type { SeedChoiceError, WalletSetupResponse } from "gui-shared/models";
import { WalletSetupRoute } from "gui-shared/models";
import { buildChoice } from "./walletSetupAnswers";
import { LIST_SX, StepHeading, WizardFrame } from "./walletWizardFrameViews";

export function RestoreBackup({
  error,
  pending,
  submitError,
  onAnswer,
}: {
  error?: SeedChoiceError;
  pending: boolean;
  submitError: string | null;
  onAnswer: (response: WalletSetupResponse) => void;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const busy = pending || reading;
  const [fileChanged, setFileChanged] = useState(false);
  const engineError =
    error?.type === "InvalidBackup" && !fileChanged
      ? error.content.message
      : null;

  async function restore() {
    if (file == null) return;
    setReading(true);
    setReadError(null);
    try {
      const archive = Array.from(new Uint8Array(await file.arrayBuffer()));
      onAnswer({
        type: "Choice",
        content: { type: "Backup", content: { archive } },
      });
    } catch (error) {
      setReadError(error instanceof Error ? error.message : String(error));
    } finally {
      setReading(false);
    }
  }

  return (
    <WizardFrame
      screenTestId="setup-screen-backup"
      step={1}
      route={WalletSetupRoute.Backup}
      error={engineError ?? readError ?? submitError}
      errorTestId={
        engineError != null ? "setup-engine-error" : "setup-submit-error"
      }
      onBack={busy ? undefined : () => onAnswer({ type: "Back" })}
      main={
        <Button
          variant="contained"
          disabled={file == null || busy || engineError != null}
          onClick={restore}
          data-testid="setup-backup-restore"
        >
          {busy ? "Restoring…" : "Restore wallet"}
        </Button>
      }
    >
      <StepHeading>Restore from a backup file</StepHeading>
      <Typography color="text.secondary">
        Restores the full profile, including swap data, from your
        eigenwallet.zip.
      </Typography>
      <Button
        variant="outlined"
        fullWidth
        disabled={busy}
        onClick={() => fileInputRef.current?.click()}
        data-testid="setup-backup-picker"
        sx={{
          p: 3,
          borderRadius: 3,
          border: "2px dashed",
          borderColor: "divider",
          bgcolor: "transparent",
          flexDirection: "column",
          gap: 0.5,
          textTransform: "none",
        }}
      >
        <UploadFileOutlined />
        <Typography component="span">Choose ZIP file</Typography>
        <Typography
          component="span"
          variant="body2"
          color="text.secondary"
          sx={{ overflowWrap: "anywhere", maxWidth: "100%" }}
          aria-live="polite"
        >
          {file?.name ?? "No file selected"}
        </Typography>
      </Button>
      <input
        ref={fileInputRef}
        type="file"
        accept=".zip,application/zip"
        hidden
        disabled={busy}
        data-testid="setup-backup-file"
        onChange={(event) => {
          setFile(event.target.files?.[0] ?? null);
          setFileChanged(true);
          setReadError(null);
        }}
      />
    </WizardFrame>
  );
}

export function RestoreFromPhrase({
  error,
  seed,
  pending,
  submitError,
  onSeedChange,
  onAnswer,
}: {
  error?: SeedChoiceError;
  seed: string;
  pending: boolean;
  submitError: string | null;
  onSeedChange: (seed: string) => void;
  onAnswer: (response: WalletSetupResponse) => void;
}) {
  const [edited, setEdited] = useState(false);
  const engineError =
    error?.type === "InvalidSeedPhrase" && !edited
      ? error.content.message
      : null;
  const choice = buildChoice(WalletSetupRoute.Existing, null, seed);
  const seedWordCount =
    seed.trim() === "" ? 0 : seed.trim().split(/\s+/).length;
  const seedInputRef = useRef<HTMLTextAreaElement>(null);
  const seedFieldRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (viewport == null) {
      return;
    }

    const keepFocusedSeedVisible = () => {
      const seedInput = seedInputRef.current;
      if (seedInput == null || document.activeElement !== seedInput) {
        return;
      }

      seedFieldRef.current?.scrollIntoView({ block: "center" });
    };

    viewport.addEventListener("resize", keepFocusedSeedVisible);
    return () => viewport.removeEventListener("resize", keepFocusedSeedVisible);
  }, []);

  return (
    <WizardFrame
      screenTestId={`setup-screen-${WalletSetupRoute.Existing}`}
      step={1}
      route={WalletSetupRoute.Existing}
      error={engineError ?? submitError}
      errorTestId={
        engineError != null ? "setup-engine-error" : "setup-submit-error"
      }
      onBack={pending ? undefined : () => onAnswer({ type: "Back" })}
      main={
        <Button
          variant="contained"
          data-testid="setup-choose-continue"
          disabled={choice == null || pending || engineError != null}
          onClick={() => choice != null && onAnswer(choice)}
        >
          Restore wallet
        </Button>
      }
    >
      <StepHeading>Enter your recovery phrase</StepHeading>
      <Box component="ul" sx={LIST_SX}>
        <li>Enter the 12 words in order, separated by spaces</li>
        <li>This restores the wallet’s balance and its swaps</li>
      </Box>
      <TextField
        ref={seedFieldRef}
        inputRef={seedInputRef}
        fullWidth
        multiline
        minRows={3}
        maxRows={5}
        disabled={pending}
        error={engineError != null}
        label="Recovery phrase"
        placeholder="12 words separated by spaces"
        value={seed}
        onChange={(event) => {
          setEdited(true);
          onSeedChange(event.target.value);
        }}
        slotProps={{
          input: {
            endAdornment: (
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ alignSelf: "flex-end", whiteSpace: "nowrap", mb: 0.5 }}
              >
                {seedWordCount}/12 words
              </Typography>
            ),
          },
          htmlInput: { "data-testid": "setup-seed-input" },
        }}
      />
    </WizardFrame>
  );
}
