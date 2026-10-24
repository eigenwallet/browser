import {
  Alert,
  Box,
  Button,
  CircularProgress,
  FormControlLabel,
  Paper,
  Radio,
  RadioGroup,
  TextField,
  Typography,
} from "@mui/material";
import {
  AccountBalanceWalletOutlined,
  AddCircleOutline,
  ArrowForward,
  FolderOpenOutlined,
  KeyOutlined,
  UploadFileOutlined,
} from "@mui/icons-material";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  BackupSeedStep,
  CircularProgressWithSubtitle,
} from "gui-shared/components";
import type {
  RememberedWallet,
  SeedChoiceError,
  WalletSetupRequest,
  WalletSetupResponse,
} from "gui-shared/models";
import { WalletSetupRoute } from "gui-shared/models";
import { resolveSetup } from "./engine";
import { useBrowserSelector } from "./store";
import { buildChoice } from "./walletSetupAnswers";
import { SeedIdentityDiagram, WalletPrimer } from "./WalletSetupVisuals";

export default function WalletSetupWizard({
  idle = null,
}: {
  idle?: ReactNode;
}) {
  const request = useBrowserSelector((state) => state.browserTaker.walletSetup);
  const inProgress = useBrowserSelector(
    (state) => state.browserTaker.walletSetupInProgress,
  );
  const [existingSeedDraft, setExistingSeedDraft] = useState("");
  const [choosingWallet, setChoosingWallet] = useState(false);

  useEffect(() => {
    if (!shouldRetainExistingSeedDraft(request, inProgress)) {
      setExistingSeedDraft("");
    }
  }, [inProgress, request]);

  const content =
    request != null ? (
      <WalletSetupStep
        key={request.request_id}
        request={request}
        existingSeedDraft={existingSeedDraft}
        choosingWallet={choosingWallet}
        onExistingSeedDraftChange={setExistingSeedDraft}
        onChooseWallet={() => setChoosingWallet(true)}
      />
    ) : inProgress ? (
      <WalletSetupProgress />
    ) : (
      idle
    );

  if (content === null) return null;
  return (
    <Paper
      variant="outlined"
      component="section"
      aria-label="Wallet setup"
      data-testid="wallet-setup-widget"
      sx={{
        width: "100%",
        maxWidth: 680,
        mx: "auto",
        overflow: "hidden",
        borderRadius: 4,
        "& h1": {
          fontSize: { xs: "1.5rem", sm: "1.75rem" },
          fontWeight: 700,
        },
      }}
    >
      <Box
        sx={{
          px: { xs: 2.5, sm: 3.5 },
          py: 1.5,
          borderBottom: "1px solid",
          borderColor: "divider",
          display: "flex",
          alignItems: "center",
          gap: 1,
        }}
      >
        <AccountBalanceWalletOutlined fontSize="small" color="primary" />
        <Typography variant="body2" fontWeight={700}>
          Wallet setup
        </Typography>
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ ml: "auto" }}
        >
          In your extension
        </Typography>
      </Box>
      {content}
    </Paper>
  );
}

export function shouldRetainExistingSeedDraft(
  request: WalletSetupRequest | null,
  inProgress: boolean,
): boolean {
  if (request == null) {
    return inProgress;
  }

  return (
    request.step.type === "SeedDetails" &&
    request.step.content.route === WalletSetupRoute.Existing
  );
}

function WalletSetupProgress() {
  return (
    <WizardFrame
      screenTestId="setup-screen-progress"
      contentWidth={760}
      actions={
        <Button variant="contained" size="large" disabled>
          Opening wallet…
        </Button>
      }
    >
      <>
        <Typography variant="body2" color="primary.main" fontWeight={700}>
          Wallet setup
        </Typography>
        <Typography
          component="h1"
          id="wallet-setup-title"
          variant="h3"
          sx={{
            mt: 0.5,
            mb: 1,
            fontSize: { xs: "2rem", sm: "3rem" },
          }}
        >
          Opening your wallet
        </Typography>
        <Typography color="text.secondary" lineHeight={1.6} sx={{ mb: 3 }}>
          Eigenwallet is checking the selected network and opening local wallet
          storage. This can take a moment.
        </Typography>
        <Paper
          elevation={0}
          role="status"
          aria-live="polite"
          sx={{
            p: { xs: 2.5, sm: 4 },
            display: "flex",
            alignItems: "center",
            gap: 2.5,
            borderRadius: 4,
            bgcolor: "action.hover",
          }}
        >
          <CircularProgress size={36} aria-hidden="true" />
          <Box>
            <Typography component="h2" variant="h6" fontWeight={700}>
              Preparing wallet data
            </Typography>
            <Typography color="text.secondary" lineHeight={1.55}>
              This continues in the extension if you close the tab. No funds are
              moving and no swap is starting.
            </Typography>
          </Box>
        </Paper>
      </>
    </WizardFrame>
  );
}

export function WalletSetupStep({
  request,
  existingSeedDraft,
  choosingWallet,
  onExistingSeedDraftChange,
  onChooseWallet,
}: {
  request: WalletSetupRequest;
  existingSeedDraft: string;
  choosingWallet: boolean;
  onExistingSeedDraftChange: (seed: string) => void;
  onChooseWallet: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const answer = async (response: WalletSetupResponse) => {
    setPending(true);
    setSubmitError(null);
    try {
      await resolveSetup(request.request_id, response);
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : String(error));
    } finally {
      setPending(false);
    }
  };

  const unavailable = pending || request.answered;
  if (request.step.type === "Introduction") {
    return (
      <AutomaticSetupAnswer answer={{ type: "Continue" }} onAnswer={answer} />
    );
  }

  if (request.step.type === "ChooseSeed") {
    return (
      <ChooseSeed
        wallets={request.step.content.wallets}
        pending={unavailable}
        submitError={submitError}
        onAnswer={answer}
      />
    );
  }

  if (
    request.step.type === "SeedDetails" &&
    request.step.content.route === WalletSetupRoute.New
  ) {
    return (
      <AutomaticSetupAnswer
        answer={{ type: "Choice", content: { type: "NewSeed" } }}
        onAnswer={answer}
      />
    );
  }

  if (request.step.type === "SeedDetails") {
    if (request.step.content.route === WalletSetupRoute.Backup) {
      return (
        <RestoreBackup
          pending={unavailable}
          submitError={submitError}
          onAnswer={answer}
        />
      );
    }
    return (
      <SeedDetails
        route={request.step.content.route}
        error={request.step.content.error}
        wallets={request.step.content.wallets}
        seed={existingSeedDraft}
        pending={unavailable}
        submitError={submitError}
        onSeedChange={onExistingSeedDraftChange}
        onAnswer={answer}
      />
    );
  }

  return (
    <BackupSeed
      seed={request.step.content.seed}
      firstWalletSetup={request.step.content.first_wallet_setup}
      pending={unavailable}
      submitError={submitError}
      onAnswer={answer}
      onChooseWallet={onChooseWallet}
    />
  );
}

function AutomaticSetupAnswer({
  answer,
  onAnswer,
}: {
  answer: WalletSetupResponse;
  onAnswer: (response: WalletSetupResponse) => Promise<void>;
}) {
  const sent = useRef(false);

  useEffect(() => {
    if (sent.current) {
      return;
    }

    sent.current = true;
    void onAnswer(answer);
  }, [answer, onAnswer]);

  return (
    <Box
      role="status"
      sx={{
        minHeight: 220,
        display: "grid",
        placeItems: "center",
        p: 2,
      }}
    >
      <CircularProgressWithSubtitle description="Preparing wallet setup…" />
    </Box>
  );
}

export type Mode = WalletSetupRoute;

const wizardContentWidth = 1040;

const seedDetailsMaxWidth: Record<WalletSetupRoute, number> = {
  [WalletSetupRoute.Open]: 760,
  [WalletSetupRoute.New]: 860,
  [WalletSetupRoute.Existing]: 720,
  [WalletSetupRoute.Backup]: 720,
};

function Introduction({
  pending,
  onAnswer,
}: {
  pending: boolean;
  onAnswer: (response: WalletSetupResponse) => Promise<void>;
}) {
  return (
    <WizardFrame
      screenTestId="setup-screen-introduction"
      actions={
        <Button
          variant="contained"
          size="large"
          disabled={pending}
          data-testid="setup-introduction-continue"
          onClick={() => onAnswer({ type: "Continue" })}
        >
          Choose wallet
          <ArrowForward fontSize="small" />
        </Button>
      }
    >
      <>
        <Typography variant="body2" color="primary.main" fontWeight={700}>
          Non-custodial Bitcoin wallet
        </Typography>
        <Typography
          component="h1"
          id="wallet-setup-title"
          variant="h3"
          sx={{
            mt: 0.5,
            mb: 1.5,
            maxWidth: 720,
            fontSize: { xs: "2rem", sm: "2.75rem" },
            fontWeight: 750,
            letterSpacing: "-0.035em",
          }}
        >
          Set up your swap wallet
        </Typography>
        <Typography
          component="p"
          variant="h6"
          color="text.secondary"
          fontWeight={400}
          lineHeight={1.55}
          sx={{ maxWidth: 760, mb: { xs: 3, sm: 4 } }}
        >
          This wallet holds the Bitcoin used in swaps. Eigenwallet never takes
          custody, but you are responsible for keeping its recovery phrase safe.
        </Typography>
        <WalletPrimer />
        <Alert severity="info" icon={false} sx={{ mt: 2, borderRadius: 2 }}>
          Setup does not deposit funds or start a swap. You can review the
          wallet and maker connection first.
        </Alert>
      </>
    </WizardFrame>
  );
}

function ChooseSeed({
  wallets,
  pending,
  submitError,
  onAnswer,
}: {
  wallets: RememberedWallet[];
  pending: boolean;
  submitError: string | null;
  onAnswer: (response: WalletSetupResponse) => Promise<void>;
}) {
  const walletIsOpen = useBrowserSelector(
    (state) => state.browserTaker.wallet != null,
  );
  return (
    <WizardFrame screenTestId="setup-screen-choices" actions={null}>
      <>
        <Typography
          component="h1"
          id="wallet-setup-title"
          variant="h3"
          sx={{ mb: 3, fontSize: { xs: "2rem", sm: "3rem" } }}
        >
          How do you want to proceed?
        </Typography>
        {submitError != null && (
          <Alert
            severity="error"
            data-testid="setup-submit-error"
            sx={{ mb: 2 }}
          >
            {submitError}
          </Alert>
        )}
        <Box
          sx={{
            display: "grid",
            gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
            gap: { xs: 1, sm: 1.5 },
          }}
        >
          <RouteCard
            icon={<AddCircleOutline />}
            title="Generate a new wallet"
            testId="setup-new-seed"
            pending={pending}
            onClick={() =>
              onAnswer({ type: "Route", content: WalletSetupRoute.New })
            }
          />
          <RouteCard
            icon={<KeyOutlined />}
            title="Restore wallet from seed"
            testId="setup-existing-seed"
            pending={pending}
            onClick={() =>
              onAnswer({ type: "Route", content: WalletSetupRoute.Existing })
            }
          />
          <RouteCard
            icon={<FolderOpenOutlined />}
            title="Open an existing wallet"
            note={
              wallets.length === 0
                ? "No previous wallet saved in this browser"
                : undefined
            }
            testId="setup-open-wallet"
            pending={pending || wallets.length === 0}
            onClick={() =>
              onAnswer({ type: "Route", content: WalletSetupRoute.Open })
            }
          />
          <RouteCard
            icon={<UploadFileOutlined />}
            title="Restore from backup"
            testId="setup-restore-backup"
            pending={pending || walletIsOpen}
            note={
              walletIsOpen
                ? "Close the wallet in Settings to restore a backup"
                : undefined
            }
            onClick={() =>
              onAnswer({ type: "Route", content: WalletSetupRoute.Backup })
            }
          />
        </Box>
      </>
    </WizardFrame>
  );
}

export function walletSourceDescription(hasSavedWallet: boolean): string {
  if (!hasSavedWallet) {
    return "Create a fresh wallet or restore one from its recovery phrase.";
  }

  return "Choose a saved wallet from this browser, create a fresh one, or restore one from its recovery phrase.";
}

export function RestoreBackup({
  pending,
  submitError,
  onAnswer,
}: {
  pending: boolean;
  submitError: string | null;
  onAnswer: (response: WalletSetupResponse) => Promise<void>;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const busy = pending || reading;

  async function restore() {
    if (file == null) return;
    setReading(true);
    setReadError(null);
    try {
      const archive = Array.from(new Uint8Array(await file.arrayBuffer()));
      await onAnswer({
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
      contentWidth={720}
      actions={
        <>
          <Button disabled={busy} onClick={() => onAnswer({ type: "Back" })}>
            Back
          </Button>
          <Button
            variant="contained"
            size="large"
            disabled={file == null || busy}
            onClick={restore}
            data-testid="setup-backup-restore"
          >
            {busy ? "Restoring…" : "Restore wallet"}
          </Button>
        </>
      }
    >
      <>
        <SetupPageHeading
          title="Restore from backup"
          detail="Restore the full profile including swap data from your eigenwallet.zip backup."
        />
        {(readError ?? submitError) != null && (
          <Alert severity="error" sx={{ mb: 2 }}>
            {readError ?? submitError}
          </Alert>
        )}
        <Button
          variant="outlined"
          fullWidth
          disabled={busy}
          onClick={() => fileInputRef.current?.click()}
          data-testid="setup-backup-picker"
          sx={{
            p: 3,
            minHeight: 160,
            borderRadius: 3,
            flexDirection: "column",
            gap: 1,
            textTransform: "none",
          }}
        >
          <UploadFileOutlined />
          <Typography component="span">Choose ZIP file</Typography>
          <Typography
            component="span"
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
            setReadError(null);
          }}
        />
      </>
    </WizardFrame>
  );
}

function SeedDetails({
  route,
  error,
  wallets,
  seed,
  pending,
  submitError,
  onSeedChange,
  onAnswer,
}: {
  route: WalletSetupRoute;
  error?: SeedChoiceError;
  wallets: RememberedWallet[];
  seed: string;
  pending: boolean;
  submitError: string | null;
  onSeedChange: (seed: string) => void;
  onAnswer: (response: WalletSetupResponse) => Promise<void>;
}) {
  const [selected, setSelected] = useState(wallets[0]?.id ?? null);
  const errorRef = useRef<HTMLDivElement>(null);
  const choice = buildChoice(route, selected, seed);
  const hasError = error?.type === "InvalidSeedPhrase" || submitError != null;

  useEffect(() => {
    if (!hasError) {
      return;
    }

    errorRef.current?.scrollIntoView({ block: "start" });
  }, [hasError]);

  return (
    <WizardFrame
      screenTestId={`setup-screen-${route}`}
      contentWidth={seedDetailsMaxWidth[route]}
      actions={
        <SeedDetailsActions
          route={route}
          choice={choice}
          pending={pending}
          onAnswer={onAnswer}
        />
      }
    >
      <>
        {hasError && (
          <Box ref={errorRef} sx={{ mb: 2 }}>
            {error?.type === "InvalidSeedPhrase" && (
              <Alert severity="error" data-testid="setup-engine-error">
                {error.content.message}
              </Alert>
            )}
            {submitError != null && (
              <Alert
                severity="error"
                data-testid="setup-submit-error"
                sx={{ mt: 1 }}
              >
                {submitError}
              </Alert>
            )}
          </Box>
        )}
        <ModeDetails
          mode={route}
          wallets={wallets}
          selected={selected}
          seed={seed}
          pending={pending}
          onSeedChange={onSeedChange}
          onSelectedChange={setSelected}
        />
      </>
    </WizardFrame>
  );
}

export function SeedDetailsActions({
  route,
  choice,
  pending,
  onAnswer,
}: {
  route: WalletSetupRoute;
  choice: WalletSetupResponse | null;
  pending: boolean;
  onAnswer: (response: WalletSetupResponse) => Promise<void>;
}) {
  const navigation = seedDetailsNavigation(route, onAnswer);

  return (
    <>
      <Button
        data-testid={navigation.testId}
        disabled={pending}
        onClick={navigation.onClick}
      >
        {navigation.label}
      </Button>
      <Button
        variant="contained"
        size="large"
        data-testid="setup-choose-continue"
        disabled={choice == null || pending}
        onClick={() => choice != null && onAnswer(choice)}
      >
        {route === WalletSetupRoute.Open
          ? "Open wallet"
          : route === WalletSetupRoute.New
            ? "Create wallet"
            : "Restore wallet"}
      </Button>
    </>
  );
}

export function seedDetailsNavigation(
  route: WalletSetupRoute,
  onAnswer: (response: WalletSetupResponse) => Promise<void>,
) {
  if (route === WalletSetupRoute.Open) {
    return {
      testId: "setup-create-or-import",
      label: "Import or create instead",
      onClick: () => onAnswer({ type: "Restart" }),
    };
  }

  return {
    testId: "setup-route-back",
    label:
      route === WalletSetupRoute.Existing ? "Import or open instead" : "Back",
    onClick: () => onAnswer({ type: "Back" }),
  };
}

function RouteCard({
  icon,
  title,
  note,
  testId,
  pending,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  note?: string;
  testId: string;
  pending: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      fullWidth
      disableFocusRipple
      data-testid={testId}
      disabled={pending}
      onClick={onClick}
      sx={{
        position: "relative",
        display: "flex",
        flexDirection: "column",
        alignItems: "flex-start",
        justifyContent: "flex-end",
        gap: 0.5,
        minWidth: 0,
        minHeight: { xs: 132, sm: 168 },
        p: { xs: 1.75, sm: 2.5 },
        pt: { xs: 7, sm: 9 },
        textAlign: "left",
        borderRadius: 4,
        bgcolor: "action.hover",
        color: "text.primary",
        "&:hover": { bgcolor: "action.selected" },
        "&.Mui-disabled": { color: "text.disabled" },
        "&.Mui-focusVisible": {
          outline: "3px solid",
          outlineColor: "text.primary",
          outlineOffset: 2,
        },
      }}
    >
      <Box
        component="span"
        aria-hidden
        sx={{
          position: "absolute",
          top: { xs: 14, sm: 20 },
          right: { xs: 14, sm: 20 },
          display: "flex",
          color: pending ? "text.disabled" : "primary.main",
          "& svg": { fontSize: { xs: 36, sm: 44 } },
        }}
      >
        {icon}
      </Box>
      <Typography
        component="span"
        color="inherit"
        fontWeight={700}
        sx={{
          fontSize: { xs: "1rem", sm: "1.25rem" },
          lineHeight: 1.25,
          letterSpacing: "-0.01em",
        }}
      >
        {title}
      </Typography>
      {note != null && (
        <Typography component="span" variant="caption" color="text.secondary">
          {note}
        </Typography>
      )}
    </Button>
  );
}

function ModeDetails({
  mode,
  wallets,
  selected,
  seed,
  pending,
  onSeedChange,
  onSelectedChange,
}: {
  mode: Mode;
  wallets: RememberedWallet[];
  selected: string | null;
  seed: string;
  pending: boolean;
  onSeedChange: (seed: string) => void;
  onSelectedChange: (id: string) => void;
}) {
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

  if (mode === WalletSetupRoute.Open) {
    if (wallets.length === 1) {
      return (
        <>
          <SetupPageHeading
            title="Open saved wallet"
            detail="Saved in this browser."
          />
          <Box
            data-testid={`setup-wallet-${wallets[0].id}`}
            sx={{ ...savedWalletRowSx, cursor: "default" }}
          >
            <SavedWalletText wallet={wallets[0]} />
          </Box>
        </>
      );
    }

    return (
      <>
        <SetupPageHeading
          title="Choose a wallet"
          detail={`${wallets.length} wallets are saved in this browser.`}
        />
        <RadioGroup
          aria-labelledby="wallet-setup-title"
          name="saved-wallet"
          value={selected ?? ""}
          onChange={(event) => onSelectedChange(event.target.value)}
          data-testid="setup-wallet-list"
          sx={{ gap: 1 }}
        >
          {wallets.map((wallet) => (
            <FormControlLabel
              key={wallet.id}
              value={wallet.id}
              disabled={pending}
              data-testid={`setup-wallet-${wallet.id}`}
              control={
                <Radio
                  sx={{
                    color: "text.secondary",
                    "&.Mui-checked": { color: "text.primary" },
                  }}
                />
              }
              label={<SavedWalletText wallet={wallet} />}
              sx={{
                ...savedWalletRowSx,
                pl: { xs: 0.5, sm: 1 },
                "&:has(input:checked)": {
                  boxShadow: (theme) =>
                    `inset 0 0 0 2px ${theme.palette.text.primary}`,
                },
                "&:has(input:focus-visible)": {
                  outline: "3px solid",
                  outlineColor: "text.primary",
                  outlineOffset: 2,
                },
              }}
            />
          ))}
        </RadioGroup>
      </>
    );
  }

  if (mode === WalletSetupRoute.New) {
    return (
      <>
        <SetupPageHeading
          eyebrow="New recovery phrase"
          title="Create a new wallet"
          detail="Use this when you want a fresh wallet. No funds move yet—we generate the keys first, then show you the backup phrase before anything opens."
        />
        <SeedIdentityDiagram />
      </>
    );
  }

  const seedWordCount =
    seed.trim() === "" ? 0 : seed.trim().split(/\s+/).length;

  return (
    <>
      <SetupPageHeading
        title="Restore your wallet"
        detail="Import your existing 12-word seed phrase (BIP39). This restores that wallet’s balance and the swaps that were started on it."
      />
      <TextField
        ref={seedFieldRef}
        inputRef={seedInputRef}
        fullWidth
        multiline
        minRows={3}
        maxRows={5}
        disabled={pending}
        label="Recovery phrase"
        placeholder="12 words separated by spaces"
        value={seed}
        onChange={(event) => onSeedChange(event.target.value)}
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
    </>
  );
}

const savedWalletRowSx = {
  m: 0,
  minHeight: 64,
  gap: 1,
  px: { xs: 1.5, sm: 2 },
  py: 1.25,
  borderRadius: 4,
  bgcolor: "action.hover",
  "& .MuiFormControlLabel-label": { minWidth: 0 },
} as const;

function SavedWalletText({ wallet }: { wallet: RememberedWallet }) {
  return (
    <Box component="span" sx={{ display: "block", minWidth: 0 }}>
      <Typography
        component="span"
        display="block"
        fontWeight={700}
        sx={{ overflowWrap: "anywhere" }}
      >
        Wallet {wallet.id.slice(0, 8)}
      </Typography>
      <Typography
        component="span"
        display="block"
        variant="body2"
        color="text.secondary"
      >
        Saved{" "}
        {new Date(wallet.created_at_ms).toLocaleString(undefined, {
          dateStyle: "medium",
          timeStyle: "short",
        })}
      </Typography>
    </Box>
  );
}

function SetupPageHeading({
  eyebrow,
  title,
  detail,
}: {
  eyebrow?: string;
  title: string;
  detail: string;
}) {
  return (
    <Box sx={{ mb: { xs: 2, sm: 3 } }}>
      {eyebrow != null && (
        <Typography variant="body2" color="primary.main" fontWeight={700}>
          {eyebrow}
        </Typography>
      )}
      <Typography
        component="h1"
        id="wallet-setup-title"
        variant="h3"
        sx={{ mt: 0.5, mb: 1, fontSize: { xs: "2rem", sm: "3rem" } }}
      >
        {title}
      </Typography>
      <Typography color="text.secondary" lineHeight={{ xs: 1.5, sm: 1.6 }}>
        {detail}
      </Typography>
    </Box>
  );
}

function BackupSeed({
  seed,
  firstWalletSetup,
  pending,
  submitError,
  onAnswer,
  onChooseWallet,
}: {
  seed: string;
  firstWalletSetup: boolean;
  pending: boolean;
  submitError: string | null;
  onAnswer: (response: WalletSetupResponse) => Promise<void>;
  onChooseWallet: () => void;
}) {
  const [confirmed, setConfirmed] = useState(false);

  return (
    <BackupSeedPage
      seed={seed}
      firstWalletSetup={firstWalletSetup}
      confirmed={confirmed}
      pending={pending}
      submitError={submitError}
      onConfirmedChange={setConfirmed}
      onImport={() => {
        onChooseWallet();
        void onAnswer({ type: "BackupConfirmed", content: false });
      }}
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
  onImport,
  onContinue,
}: {
  seed: string;
  firstWalletSetup: boolean;
  confirmed: boolean;
  pending: boolean;
  submitError: string | null;
  onConfirmedChange: (confirmed: boolean) => void;
  onImport: () => void;
  onContinue: () => void;
}) {
  return (
    <WizardFrame
      screenTestId="setup-screen-backup"
      actions={
        <>
          <Button
            disabled={pending}
            data-testid="setup-backup-import"
            onClick={onImport}
          >
            Import or open instead
          </Button>
          <Button
            variant="contained"
            size="large"
            disabled={!confirmed || pending}
            data-testid="setup-backup-continue"
            onClick={onContinue}
          >
            Create wallet
          </Button>
        </>
      }
    >
      <>
        <Typography
          component="h1"
          id="wallet-setup-title"
          variant="h4"
          sx={{ mb: 3 }}
        >
          Save your seed phrase
        </Typography>
        {submitError != null && (
          <Alert
            severity="error"
            data-testid="setup-submit-error"
            sx={{ mb: 2 }}
          >
            {submitError}
          </Alert>
        )}
        <BackupSeedStep
          seed={seed}
          initiallyRevealed={firstWalletSetup}
          confirmed={confirmed}
          onConfirmedChange={onConfirmedChange}
          showDescription={false}
          warning={<SeedWarning firstWalletSetup={firstWalletSetup} />}
        />
      </>
    </WizardFrame>
  );
}

function SeedWarning({ firstWalletSetup }: { firstWalletSetup: boolean }) {
  return (
    <Alert severity="warning" data-testid="seed-warning">
      Write the words down, in this order.
      <br />
      {firstWalletSetup
        ? "Without them, you cannot access unused deposits."
        : "If you lose them, you lose your funds."}
      <br />
      Anyone with the words can take your funds. Never share them.
    </Alert>
  );
}

function WizardFrame({
  screenTestId,
  contentWidth = wizardContentWidth,
  actions,
  children,
}: {
  screenTestId: string;
  contentWidth?: number;
  actions: ReactNode;
  children: ReactNode;
}) {
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    mainRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <Box
      data-testid={screenTestId}
      sx={{
        height: "auto",
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        bgcolor: "background.paper",
      }}
    >
      <Box
        component={"section"}
        ref={mainRef}
        tabIndex={-1}
        aria-labelledby="wallet-setup-title"
        sx={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
          overflowY: "auto",
          overflowX: "hidden",
          outline: "none",
          px: { xs: 2.5, sm: 3.5 },
          py: 3,
          "& > *": { my: "auto" },
        }}
      >
        <Box sx={{ width: "100%", maxWidth: contentWidth, mx: "auto" }}>
          {children}
        </Box>
      </Box>
      {actions != null && (
        <Box
          component="footer"
          sx={{
            px: { xs: 2, sm: 4 },
            py: 1.75,
            borderTop: "1px solid",
            borderColor: "divider",
            bgcolor: "background.paper",
          }}
        >
          <Box
            sx={{
              width: "100%",
              maxWidth: contentWidth,
              mx: "auto",
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
              flexWrap: "wrap",
              gap: { xs: 0.5, sm: 1 },
              "& > button": { minHeight: 48 },
              "& > button.MuiButton-contained": { flexGrow: { xs: 1, sm: 0 } },
              "& > button.Mui-focusVisible": {
                outline: "3px solid",
                outlineColor: "text.primary",
                outlineOffset: 2,
              },
              "& > :first-of-type:not(:last-of-type)": { mr: "auto" },
            }}
          >
            {actions}
          </Box>
        </Box>
      )}
    </Box>
  );
}
