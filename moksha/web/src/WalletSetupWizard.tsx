import {
  Alert,
  Box,
  Button,
  Checkbox,
  CircularProgress,
  Divider,
  FormControlLabel,
  Link,
  Paper,
  Radio,
  RadioGroup,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import {
  AccountBalanceWalletOutlined,
  AddCircleOutline,
  FolderOpenOutlined,
  KeyOutlined,
  LockOpenOutlined,
  UploadFileOutlined,
} from "@mui/icons-material";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { BackupSeedStep, Jdenticon } from "gui-shared/components";
import type {
  RememberedWallet,
  SeedChoiceError,
  WalletSetupRequest,
  WalletSetupResponse,
} from "gui-shared/models";
import { WalletSetupRoute } from "gui-shared/models";
import { extensionDocsUrl } from "./docs";
import { resolveSetup } from "./engine";
import SegmentedStepper, { type WizardStep } from "./SegmentedStepper";
import { useBrowserSelector } from "./store";
import { buildChoice } from "./walletSetupAnswers";
import { walletName } from "./walletNames";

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
  const [lastRoute, setLastRoute] = useState(() => requestRoute(request));
  const [seenRequest, setSeenRequest] = useState(request);
  const [seenInProgress, setSeenInProgress] = useState(inProgress);
  if (request !== seenRequest || inProgress !== seenInProgress) {
    setSeenRequest(request);
    setSeenInProgress(inProgress);
    if (!shouldRetainExistingSeedDraft(request, inProgress)) {
      setExistingSeedDraft("");
    }
    const route = requestRoute(request);
    if (route != null) setLastRoute(route);
  }

  const content =
    request != null ? (
      <WalletSetupStep
        key={request.request_id}
        request={request}
        existingSeedDraft={existingSeedDraft}
        onExistingSeedDraftChange={setExistingSeedDraft}
      />
    ) : inProgress ? (
      <WalletSetupProgress route={lastRoute ?? WalletSetupRoute.Open} />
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
      </Box>
      {content}
    </Paper>
  );
}

function requestRoute(
  request: WalletSetupRequest | null,
): WalletSetupRoute | null {
  if (request?.step.type === "SeedDetails") return request.step.content.route;
  if (request?.step.type === "BackupSeed") return WalletSetupRoute.New;
  return null;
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

const ROUTES: Record<
  WalletSetupRoute,
  { title: string; step: WizardStep; action: string; testId: string }
> = {
  [WalletSetupRoute.New]: {
    title: "Create a new wallet",
    step: { label: "Back up phrase", Icon: AddCircleOutline },
    action: "Create wallet",
    testId: "setup-new-seed",
  },
  [WalletSetupRoute.Existing]: {
    title: "Restore from recovery phrase",
    step: { label: "Enter phrase", Icon: KeyOutlined },
    action: "Restore wallet",
    testId: "setup-existing-seed",
  },
  [WalletSetupRoute.Open]: {
    title: "Open a saved wallet",
    step: { label: "Select wallet", Icon: FolderOpenOutlined },
    action: "Open wallet",
    testId: "setup-open-wallet",
  },
  [WalletSetupRoute.Backup]: {
    title: "Restore from backup file",
    step: { label: "Choose file", Icon: UploadFileOutlined },
    action: "Restore wallet",
    testId: "setup-restore-backup",
  },
};

const ROUTE_ORDER = [
  WalletSetupRoute.New,
  WalletSetupRoute.Existing,
  WalletSetupRoute.Open,
  WalletSetupRoute.Backup,
];

function wizardSteps(route: WalletSetupRoute | null): WizardStep[] {
  return [
    { label: "Choose", Icon: AccountBalanceWalletOutlined },
    route == null
      ? { label: "Details", Icon: KeyOutlined }
      : ROUTES[route].step,
    { label: "Open", Icon: LockOpenOutlined },
  ];
}

export function WalletSetupStep({
  request,
  existingSeedDraft,
  onExistingSeedDraftChange,
}: {
  request: WalletSetupRequest;
  existingSeedDraft: string;
  onExistingSeedDraftChange: (seed: string) => void;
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
      <AutomaticSetupAnswer
        step={0}
        route={null}
        answer={{ type: "Continue" }}
        onAnswer={answer}
      />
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
        step={1}
        route={WalletSetupRoute.New}
        answer={{ type: "Choice", content: { type: "NewSeed" } }}
        onAnswer={answer}
      />
    );
  }

  if (request.step.type === "SeedDetails") {
    if (request.step.content.route === WalletSetupRoute.Backup) {
      return (
        <RestoreBackup
          error={request.step.content.error}
          pending={unavailable}
          submitError={submitError}
          onAnswer={answer}
        />
      );
    }
    if (request.step.content.route === WalletSetupRoute.Open) {
      return (
        <OpenSavedWallet
          wallets={request.step.content.wallets}
          pending={unavailable}
          submitError={submitError}
          onAnswer={answer}
        />
      );
    }
    return (
      <RestoreFromPhrase
        error={request.step.content.error}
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
    />
  );
}

function AutomaticSetupAnswer({
  step,
  route,
  answer,
  onAnswer,
}: {
  step: number;
  route: WalletSetupRoute | null;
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
  const [route, setRoute] = useState(
    wallets.length > 0 ? WalletSetupRoute.Open : WalletSetupRoute.New,
  );
  const detail: Record<WalletSetupRoute, string> = {
    [WalletSetupRoute.New]: "Get a new recovery phrase",
    [WalletSetupRoute.Existing]: "Enter your 12 words",
    [WalletSetupRoute.Open]:
      wallets.length === 0
        ? "No wallet saved in this browser"
        : wallets.length === 1
          ? "1 wallet saved in this browser"
          : `${wallets.length} wallets saved in this browser`,
    [WalletSetupRoute.Backup]: walletIsOpen
      ? "Close the wallet in Settings to restore a backup"
      : "Your eigenwallet.zip, with swap data",
  };
  const unavailable: Record<WalletSetupRoute, boolean> = {
    [WalletSetupRoute.New]: false,
    [WalletSetupRoute.Existing]: false,
    [WalletSetupRoute.Open]: wallets.length === 0,
    [WalletSetupRoute.Backup]: walletIsOpen,
  };

  return (
    <WizardFrame
      screenTestId="setup-screen-choices"
      step={0}
      route={route}
      error={submitError}
      main={
        <Button
          variant="contained"
          data-testid="setup-route-continue"
          disabled={pending || unavailable[route]}
          onClick={() => onAnswer({ type: "Route", content: route })}
        >
          Continue
        </Button>
      }
    >
      <StepHeading>How do you want to start?</StepHeading>
      <OptionList
        name="wallet-route"
        value={route}
        onChange={(value) => setRoute(value as WalletSetupRoute)}
      >
        {ROUTE_ORDER.map((option) => {
          const { title, step, testId } = ROUTES[option];
          return (
            <OptionRow
              key={option}
              value={option}
              testId={testId}
              disabled={pending || unavailable[option]}
              media={<step.Icon sx={{ fontSize: 22 }} />}
              title={title}
              detail={detail[option]}
            />
          );
        })}
      </OptionList>
    </WizardFrame>
  );
}

export function RestoreBackup({
  error,
  pending,
  submitError,
  onAnswer,
}: {
  error?: SeedChoiceError;
  pending: boolean;
  submitError: string | null;
  onAnswer: (response: WalletSetupResponse) => Promise<void>;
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
  onAnswer: (response: WalletSetupResponse) => Promise<void>;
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

function OpenSavedWallet({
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
  const [selected, setSelected] = useState(wallets[0]?.id ?? null);
  const choice = buildChoice(WalletSetupRoute.Open, selected, "");

  return (
    <WizardFrame
      screenTestId={`setup-screen-${WalletSetupRoute.Open}`}
      step={1}
      route={WalletSetupRoute.Open}
      error={submitError}
      errorTestId="setup-submit-error"
      onBack={pending ? undefined : () => onAnswer({ type: "Back" })}
      main={
        <Button
          variant="contained"
          data-testid="setup-choose-continue"
          disabled={choice == null || pending}
          onClick={() => choice != null && onAnswer(choice)}
        >
          Open wallet
        </Button>
      }
    >
      <StepHeading>Open a saved wallet</StepHeading>
      <OptionList
        name="saved-wallet"
        value={selected ?? ""}
        onChange={setSelected}
        testId="setup-wallet-list"
      >
        {wallets.map((wallet) => (
          <OptionRow
            key={wallet.id}
            value={wallet.id}
            testId={`setup-wallet-${wallet.id}`}
            disabled={pending}
            media={<Jdenticon value={wallet.id} size={28} />}
            title={walletName(wallet.id)}
            detail={
              <>
                Created{" "}
                {new Date(wallet.created_at_ms).toLocaleString(undefined, {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}{" "}
                ·{" "}
                <Box
                  component="span"
                  sx={{ fontFamily: "monospace", fontSize: 12 }}
                >
                  {wallet.id.slice(0, 8)}
                </Box>
              </>
            }
          />
        ))}
      </OptionList>
    </WizardFrame>
  );
}

function BackupSeed({
  seed,
  firstWalletSetup,
  pending,
  submitError,
  onAnswer,
}: {
  seed: string;
  firstWalletSetup: boolean;
  pending: boolean;
  submitError: string | null;
  onAnswer: (response: WalletSetupResponse) => Promise<void>;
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
  seed: string;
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
  useEffect(() => {
    if (revealed) confirmationRef.current?.focus();
  }, [revealed]);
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
      belowMain={
        <FormControlLabel
          sx={{ mr: 0 }}
          control={
            <Checkbox
              inputRef={confirmationRef}
              checked={confirmed}
              disabled={!revealed || pending}
              onChange={(event) => onConfirmedChange(event.target.checked)}
            />
          }
          label="I have written down my seed phrase"
        />
      }
    >
      <StepHeading>Save your recovery phrase</StepHeading>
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

function WalletSetupProgress({ route }: { route: WalletSetupRoute }) {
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
            width: 1,
            height: 1,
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
  const [index, setIndex] = useState(0);
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    let fade: ReturnType<typeof setTimeout> | undefined;
    const timer = setInterval(() => {
      setVisible(false);
      fade = setTimeout(() => {
        setIndex((current) => (current + 1) % OPENING_PHRASES.length);
        setVisible(true);
      }, PHRASE_FADE_MS);
    }, PHRASE_INTERVAL_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(fade);
    };
  }, []);

  return (
    <Typography
      aria-hidden
      color="text.secondary"
      data-testid="setup-opening-phrase"
      sx={{
        textAlign: "center",
        opacity: visible ? 1 : 0,
        transition: `opacity ${PHRASE_FADE_MS}ms ease`,
        "@media (prefers-reduced-motion: reduce)": { transition: "none" },
      }}
    >
      {OPENING_PHRASES[index]}
    </Typography>
  );
}

const LIST_SX = {
  pl: 2.5,
  m: 0,
  display: "grid",
  gap: 0.75,
  color: "text.secondary",
} as const;

function StepHeading({ children }: { children: ReactNode }) {
  return (
    <Typography component="h1" id="wallet-setup-title" variant="h6">
      {children}
    </Typography>
  );
}

function OptionList({
  name,
  value,
  onChange,
  testId,
  children,
}: {
  name: string;
  value: string;
  onChange: (value: string) => void;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <RadioGroup
      aria-labelledby="wallet-setup-title"
      name={name}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      data-testid={testId}
      sx={{ borderTop: 1, borderColor: "divider" }}
    >
      {children}
    </RadioGroup>
  );
}

function OptionRow({
  value,
  testId,
  disabled,
  media,
  title,
  detail,
}: {
  value: string;
  testId: string;
  disabled: boolean;
  media: ReactNode;
  title: string;
  detail: ReactNode;
}) {
  return (
    <FormControlLabel
      value={value}
      disabled={disabled}
      data-testid={testId}
      labelPlacement="start"
      control={
        <Radio
          sx={{
            color: "text.secondary",
            "&.Mui-checked": { color: "text.primary" },
          }}
        />
      }
      label={
        <Box
          sx={{ display: "flex", alignItems: "center", gap: 1.75, minWidth: 0 }}
        >
          <Box
            sx={{
              width: 40,
              height: 40,
              flexShrink: 0,
              display: "grid",
              placeItems: "center",
              borderRadius: "50%",
              bgcolor: "action.hover",
            }}
          >
            {media}
          </Box>
          <Box sx={{ minWidth: 0 }}>
            <Typography fontWeight={500} sx={{ overflowWrap: "anywhere" }}>
              {title}
            </Typography>
            <Typography
              variant="body2"
              color="text.secondary"
              sx={{ fontSize: 13 }}
            >
              {detail}
            </Typography>
          </Box>
        </Box>
      }
      sx={{
        m: 0,
        py: 1.25,
        pl: 0.5,
        justifyContent: "space-between",
        gap: 1,
        borderBottom: 1,
        borderColor: "divider",
        "& .MuiFormControlLabel-label": { flex: 1, minWidth: 0 },
        "&:hover": { bgcolor: disabled ? undefined : "action.hover" },
        "&:has(input:focus-visible)": {
          outline: "3px solid",
          outlineColor: "text.primary",
          outlineOffset: 2,
        },
      }}
    />
  );
}

const STEP_MIN_HEIGHT = { sm: 535, md: 481 };

function WizardFrame({
  screenTestId,
  step,
  route,
  help = true,
  error = null,
  errorTestId = "setup-submit-error",
  onBack,
  backTestId = "setup-route-back",
  main = null,
  belowMain = null,
  children,
}: {
  screenTestId: string;
  step: number;
  route: WalletSetupRoute | null;
  help?: boolean;
  error?: string | null;
  errorTestId?: string;
  onBack?: () => void;
  backTestId?: string;
  main?: ReactNode;
  belowMain?: ReactNode;
  children: ReactNode;
}) {
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    mainRef.current?.focus({ preventScroll: true });
  }, []);

  const px = { xs: 2.5, sm: 3.5 };
  return (
    <Box data-testid={screenTestId}>
      <Box sx={{ px, py: 2 }}>
        <SegmentedStepper steps={wizardSteps(route)} step={step} />
      </Box>
      <Divider />
      <Box
        component="section"
        ref={mainRef}
        tabIndex={-1}
        aria-labelledby="wallet-setup-title"
        sx={{
          px,
          py: 2.5,
          minHeight: STEP_MIN_HEIGHT,
          display: "flex",
          flexDirection: "column",
          gap: 1.5,
          outline: "none",
        }}
      >
        {children}
        {help && (
          <Typography
            variant="body2"
            color="text.secondary"
            sx={{ mt: "auto", pt: 0.5, fontSize: 13 }}
          >
            Need help?{" "}
            <Link
              href={extensionDocsUrl("wallet")}
              target="_blank"
              rel="noopener"
              color="inherit"
            >
              See the wallet guide
            </Link>
          </Typography>
        )}
      </Box>
      <Divider />
      <Box
        component="footer"
        sx={{
          px,
          py: 1.5,
          display: "flex",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 1,
          "& > button.Mui-focusVisible": {
            outline: "3px solid",
            outlineColor: "text.primary",
            outlineOffset: 2,
          },
        }}
      >
        <Button
          data-testid={onBack ? backTestId : undefined}
          onClick={onBack}
          disabled={onBack == null}
          sx={{ visibility: onBack ? "visible" : "hidden" }}
        >
          Back
        </Button>
        <Box sx={{ flex: 1 }} />
        <Tooltip
          open={error != null}
          title={
            error != null && (
              <span role="alert" data-testid={errorTestId}>
                {error}
              </span>
            )
          }
          placement="top-end"
          arrow
          disableHoverListener
          disableFocusListener
          disableTouchListener
          slotProps={{
            tooltip: {
              sx: {
                bgcolor: "error.main",
                color: "error.contrastText",
                fontSize: 13,
                lineHeight: "18px",
                maxWidth: 320,
                overflowWrap: "anywhere",
              },
            },
            arrow: { sx: { color: "error.main" } },
          }}
        >
          <Box component="span" sx={{ display: "inline-flex" }}>
            {main}
          </Box>
        </Tooltip>
        {belowMain != null && (
          <Box
            sx={{
              flexBasis: "100%",
              display: "flex",
              justifyContent: "flex-end",
            }}
          >
            {belowMain}
          </Box>
        )}
      </Box>
    </Box>
  );
}
