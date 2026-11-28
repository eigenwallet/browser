import {
  closeIdlePrompt,
  PROMPT_WINDOW,
  reportShownSteps,
} from "./promptWindow";
import { visibleQuestionIds } from "./promptQuestions";
import SwapStepFrame, { SwapStepBox } from "./SwapStepFrame";
import WebsiteControlDialog from "./WebsiteControlDialog";
import WebsiteOrigin from "./WebsiteOrigin";
import {
  subscribeWebsiteStart,
  websiteStartSnapshot,
  type WebsiteStart,
} from "./websiteStart";
import type { WebsiteStartCommand } from "./extensionProtocol";
import { walletName } from "./walletNames";
import { openMoksha } from "./walletTab";
import {
  subscribeWebsiteControl,
  websiteControlSnapshot,
} from "./websiteControl";
import useAddressValidation from "./useAddressValidation";
import { useSyncExternalStore, type ReactNode } from "react";
import {
  extensionConnectionSnapshot,
  subscribeExtensionConnection,
} from "./extensionConnection";
import ExtensionHome from "./ExtensionHome";
import ExtensionConnectionStatus from "./ExtensionConnectionStatus";
import ExtensionSiteSettings from "./ExtensionSiteSettings";
import ExtensionEngineControls from "./ExtensionEngineControls";
import RecoveryModeNotice from "./RecoveryModeNotice";
import { recoveryModeSnapshot, subscribeRecoveryMode } from "./recoveryMode";
import WalletSetupWizard from "./WalletSetupWizard";
import { CrashStorageWarning } from "./EngineCrashesPanel";
import CheckCircleRounded from "@mui/icons-material/CheckCircleRounded";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import SyncIcon from "@mui/icons-material/Sync";
import DownloadOutlined from "@mui/icons-material/DownloadOutlined";
import KeyOutlined from "@mui/icons-material/KeyOutlined";
import MonitorHeartOutlined from "@mui/icons-material/MonitorHeartOutlined";
import AddIcon from "@mui/icons-material/Add";
import QrCode2Icon from "@mui/icons-material/QrCode2";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import CloseIcon from "@mui/icons-material/Close";
import HelpOutlineIcon from "@mui/icons-material/HelpOutline";
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  type ButtonProps,
  Checkbox,
  CircularProgress,
  Divider,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  FormControlLabel,
  IconButton,
  Paper,
  Popover,
  Radio,
  RadioGroup,
  SvgIcon,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import defaultMoneroNodes from "../../default-monero-nodes.json";
import { useEffect, useMemo, useRef, useState } from "react";
import { shallowEqual } from "react-redux";
import { useSnackbar } from "notistack";
import QRCode from "react-qr-code";
import {
  ActionableMonospaceTextBox,
  ClickToCopy,
  BitcoinIcon,
  PiconeroAmount,
  PromiseInvokeButton,
  SatsAmount,
  SeedPhraseDisplay,
  SwapStatePage,
  SwapContentBox,
  SWAP_CONTENT_MAX_WIDTH,
  CircularProgressWithSubtitle,
  MoneroIcon,
} from "gui-shared/components";
import {
  BidQuote,
  type BitcoinLockAmountEstimate,
  BitcoinLockEstimatePurpose,
  BitcoinNetwork,
  Command,
  effectiveSwapProgressEvent,
  type PendingLockBitcoinApprovalRequest,
  type SwapStartContext,
  SwapDriverPhase,
  type SwapSetupErrorKind,
  SwapState,
} from "gui-shared/models";
import { useAppDispatch } from "gui-shared/store";
import {
  makerSubscriptionCommandCompleted,
  makerSubscriptionFailed,
  makerSubscriptionRequested,
  makerSubscriptionRetryRequested,
  moneroNodeSuggestionsLoaded,
  selectEndpoints,
  selectSyncServers,
  type MoneroLockConfirmations,
  setMoneroAddress,
  setBitcoinRefundAddress,
  bitcoinQuickAmountSelected,
  makerDialAddresses,
  makerQuoteUrl,
  setBitcoinAmountInput,
  setupWalletCommand,
  captchaReopened,
} from "./browserTakerSlice";
import {
  selectAnySwapDriverLive,
  selectFirstSwapSetupError,
  selectStartBeforeLock,
  selectStartConfirming,
  selectStoppedSetups,
  selectSwapCardIds,
  selectSwapPlaybackAction,
  swapSetupViewSaved,
  swapStartErrorChanged,
  websiteStartHeld,
  swapTerminalCardDismissed,
  type BrowserStartFlow,
  type BrowserSwapDriver,
} from "./browserSwapsSlice";
import {
  cancelSwap,
  extensionReviewsSnapshot,
  restartInRecovery,
  subscribeExtensionReviews,
  loadOlderPastSwaps,
  refreshResumableSwaps,
  refreshWalletTransactions,
  requestAutoResume,
  requestBitcoinLockEstimate,
  requestSwapDrivers,
  resumeSwap,
  sendCommand,
} from "./engine";
import { engineDeath } from "./engineLifecycle";
import { PastSwapHistory } from "./pastSwapViews";
import { WalletActivity } from "./WalletActivity";
import MakerRedialCountdown from "./MakerRedialCountdown";
import RetryBackoffAlert, { activeRetryDeadline } from "./RetryBackoffAlert";
import LockBitcoinApprovalReceipt from "./LockBitcoinApprovalReceipt";
import SectionHeading from "./SectionHeading";
import SwapAmountsToolbar, { selectSwapAmounts } from "./SwapAmountsToolbar";
import SwapCompletePane from "./SwapCompletePane";
import { estimateSwapEtaMinutes } from "./swapEta";
import { errorKind } from "./swapSetupErrors";
import { SWAP_RUN_STEPS, swapSteps } from "./swapSteps";
import {
  selectMakerOfferView,
  selectPendingLockBitcoinApproval,
  selectSwapCardAction,
  selectVisibleResumableSwaps,
  type MakerOfferView,
} from "./makerOffer";
import { useBrowserSelector } from "./store";
import { EngineQueryFailureAlert, ResumableSwapRows } from "./storageSyncViews";
import { EngineState, useEngine, useReloadEngine } from "./useEngine";
import { useWalletAutoSync, useWalletSyncRecovery } from "./useWalletAutoSync";
import {
  amountEstimateIsValid,
  amountEstimateValidationError,
  bitcoinDepositSats,
  bitcoinDepositUri,
  BITCOIN_DUST_SATS,
  lockWithinWalletBudget,
  formatSatsForBtcInput,
  fractionOfMaximum,
  roundPresetSats,
  maximumEstimate,
  parseBtcToSats,
  scheduleDefaultAmount,
} from "./swapAmount";
import {
  NEW_SWAP_BUTTON_DELAY_MS,
  swapCardHidesSetup,
  swapSetupVisibility,
} from "./swapSetupVisibility";
import { walletIsSyncing, walletSyncFailures } from "./walletOperationViews";
import BrowserAppShell from "./BrowserAppShell";
import BrowserDiagnosticsPanel from "./BrowserDiagnosticsPanel";
import BrowserSettingsPanel from "./BrowserSettingsPanel";
import CaptchaDialogs from "./CaptchaDialogs";
import ExpandableErrorDetails from "./ExpandableErrorDetails";
import EngineLoadPage from "./EngineLoadPage";
import SwapCardFrame from "./SwapCardFrame";
import SwapTutorial from "./SwapTutorial.tsx";
import OpenSwapsNotice from "./OpenSwapsNotice";
import WalletSyncStatus from "./WalletSyncStatus";
import SwapBackupNotice from "./SwapBackupNotice";
import { downloadWalletBackup } from "./walletBackup";
import { endpointUrls } from "./endpoints";
import {
  swapTutorialAnchor,
  swapTutorialAnchorSelector,
  type SwapTutorialTarget,
} from "./swapTutorial";
import SwapDetailsDialog, {
  runningSwapPrivateDetails,
} from "./SwapDetailsDialog";
import SwapSetupFailureDialog from "./SwapSetupFailureDialog";
import SwapSetupStopped from "./SwapSetupStopped";
import SwapLogsDialog from "./SwapLogsDialog";
import {
  openExtensionWallet,
  subscribeExtensionOpenFailure,
  usesExtension,
} from "./extensionTransport";
import {
  ExtensionAction,
  ExtensionConnectPage,
  ExtensionNotice,
} from "./ExtensionNotice";
import SwapSetupLabel, { swapSetupPhase } from "./SwapSetupLabel";
import SwapFlowCard, {
  promptContentSx,
  swapFlowCardSx,
  swapFlowDialogPaperSx,
  SWAP_CARD_MAX_WIDTH,
  SWAP_FLOW_MAX_WIDTH,
  swapFlowActionSx,
} from "./SwapFlowCard";

const FAUCET_URL = "https://testnet-services.invalid/faucet";

type WalletPageView = "overview" | "recovery";
export default function BrowserTakerPage() {
  const extensionConnection = useSyncExternalStore(
    subscribeExtensionConnection,
    extensionConnectionSnapshot,
    extensionConnectionSnapshot,
  );
  const engine = useEngine();
  const syncErrors = useBrowserSelector(
    (state) =>
      walletSyncFailures(
        state.browserTaker.walletOperations,
        state.browserTaker.wallet != null,
      ).map((failure) => failure.error),
    shallowEqual,
  );
  const [captchaBarSlot, setCaptchaBarSlot] = useState<HTMLElement | null>(
    null,
  );
  const anySwapRunning = useBrowserSelector((state) =>
    selectAnySwapDriverLive(state.browserSwaps),
  );
  useWalletSyncRecovery({
    engine,
    failed: syncErrors.length > 0,
    swapRunning: anySwapRunning,
  });
  const reopeningWallet = useBrowserSelector(
    (state) =>
      !usesExtension &&
      state.browserTaker.activeWallet !== null &&
      state.browserTaker.walletSetup === null &&
      !state.browserTaker.walletSetupInProgress,
  );
  const restart = useReloadEngine();
  const recovering = useSyncExternalStore(
    subscribeRecoveryMode,
    recoveryModeSnapshot,
  );
  const setupFailed = useBrowserSelector(
    (state) => state.browserTaker.walletSetupError != null,
  );
  const dispatch = useAppDispatch();
  const { maker } = useBrowserSelector(selectEndpoints);
  const network = useBrowserSelector((state) => state.browserTaker.network);
  const makerSubscription = useBrowserSelector(
    (state) => state.browserTaker.makerSubscription,
  );
  const offerView = useBrowserSelector(selectMakerOfferView);
  const makerRequest = useRef<{
    maker: string;
    wallet: object;
    request_id: string;
  } | null>(null);
  useEffect(() => {
    dispatch(moneroNodeSuggestionsLoaded(defaultMoneroNodes));
  }, [dispatch]);

  useEffect(() => {
    if (
      import.meta.env.VITE_FIREFOX_EXTENSION === true ||
      (usesExtension && extensionConnection.state !== "connected")
    )
      return;
    const selectedMaker = maker.trim();
    if (
      selectedMaker === "" ||
      engine.lifecycle.phase !== "ready" ||
      engine.wallet == null ||
      makerSubscription?.maker === selectedMaker ||
      (makerRequest.current?.maker === selectedMaker &&
        makerRequest.current.wallet === engine.wallet)
    ) {
      return;
    }

    const requestId = crypto.randomUUID();
    makerRequest.current = {
      maker: selectedMaker,
      wallet: engine.wallet,
      request_id: requestId,
    };
    const request = sendCommand({
      cmd: "subscribe_maker",
      args: {
        maker: makerDialAddresses(network),
        quote_url: makerQuoteUrl(network),
      },
    });
    dispatch(
      makerSubscriptionRequested({
        maker: selectedMaker,
        request_id: requestId,
      }),
    );
    request.then(
      () => {
        if (makerRequest.current?.request_id === requestId) {
          makerRequest.current = null;
        }
        dispatch(
          makerSubscriptionCommandCompleted({
            maker: selectedMaker,
            request_id: requestId,
          }),
        );
      },
      (error: unknown) => {
        if (makerRequest.current?.request_id === requestId) {
          makerRequest.current = null;
        }
        dispatch(
          makerSubscriptionFailed({
            maker: selectedMaker,
            request_id: requestId,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      },
    );
  }, [
    dispatch,
    engine.lifecycle.phase,
    engine.wallet,
    maker,
    network,
    makerSubscription?.maker,
    extensionConnection.state,
  ]);

  const connection = makerConnectionPresentation(offerView);

  const { lifecycle } = engine;
  if (usesExtension && extensionConnection.state !== "connected")
    return <ExtensionConnectPage died={engineDeath(lifecycle)} />;
  if (
    PROMPT_WINDOW &&
    (lifecycle.phase === "dead" || lifecycle.phase === "ready")
  )
    return <PromptWindow engine={engine} />;
  if (
    lifecycle.phase !== "ready" &&
    !(lifecycle.phase === "dead" && lifecycle.wasReady)
  ) {
    if (usesExtension)
      return <ExtensionConnectPage died={engineDeath(lifecycle)} />;
    return (
      <EngineLoadPage
        lifecycle={lifecycle}
        onReload={restart.reload}
        reloadError={restart.error}
      />
    );
  }

  return (
    <>
      <CaptchaDialogs barSlot={captchaBarSlot} />
      {import.meta.env.VITE_FIREFOX_EXTENSION === true && (
        <WebsiteControlDialog />
      )}
      {usesExtension && <ExtensionReviewPopup />}
      {usesExtension && <ExtensionOpenFailureNotice />}
      {usesExtension && <WebsiteStartSync engine={engine} />}
      {!usesExtension && <SwapBackupNotice />}
      <BrowserAppShell
        walletControls={!usesExtension}
        walletReady={engine.wallet != null}
        reopeningWallet={reopeningWallet}
        balance={<BitcoinBalance engine={engine} variant="inherit" />}
        headerNotice={
          <>
            <OpenSwapsNotice />
            <WalletSyncStatus
              errors={syncErrors}
              syncing={walletIsSyncing(
                engine.wallet != null,
                engine.activeWalletOperation,
              )}
              retry={
                <EngineButton
                  engine={engine}
                  testId="wallet-sync-retry"
                  size="small"
                  command={() => ({ cmd: "sync_wallet" })}
                >
                  Retry now
                </EngineButton>
              }
            />
            <Box ref={setCaptchaBarSlot} sx={{ display: "contents" }} />
          </>
        }
        walletConnection={<ExtensionNotice />}
        belowHeader={
          import.meta.env.VITE_FIREFOX_EXTENSION === true ? (
            <ExtensionConnectionStatus />
          ) : null
        }
        notices={
          <Box
            sx={{
              width: "100%",
              maxWidth: SWAP_CONTENT_MAX_WIDTH,
              mx: "auto",
              display: "flex",
              flexDirection: "column",
              gap: { xs: 2, sm: 3 },
              "&:empty": { display: "none" },
            }}
          >
            {usesExtension && engine.wallet === null && (
              <ExtensionAction>
                Create or open your wallet in the extension to start swapping.
              </ExtensionAction>
            )}
            {!usesExtension && <EngineDeathPane engine={engine} />}
            <WalletSetupFailurePane />
          </Box>
        }
        walletPanel={<WalletPage engine={engine} />}
        onOpenWallet={usesExtension ? openExtensionWallet : undefined}
        settingsPanel={
          usesExtension ? (
            <ExtensionAction>
              Manage wallet and network settings in the extension.
            </ExtensionAction>
          ) : (
            <>
              {import.meta.env.VITE_FIREFOX_EXTENSION === true && (
                <ExtensionSiteSettings />
              )}
              <BrowserSettingsPanel
                actions={
                  import.meta.env.VITE_FIREFOX_EXTENSION === true && (
                    <ExtensionEngineControls />
                  )
                }
              />
            </>
          )
        }
        diagnosticsPanel={
          usesExtension ? (
            <ExtensionAction>
              Detailed logs and diagnostics are available in the extension.
            </ExtensionAction>
          ) : (
            <BrowserDiagnosticsPanel
              maker={connection}
              faucet={
                import.meta.env.VITE_NETWORK === "mainnet" ? null : (
                  <GetBitcoinButton engine={engine} />
                )
              }
            />
          )
        }
      >
        <Box
          data-testid="swap-workspace"
          sx={{
            flex: 1,
            minHeight: 0,
            display: "flex",
            flexDirection: "column",
          }}
        >
          {import.meta.env.VITE_FIREFOX_EXTENSION === true ? (
            <ExtensionHome
              balance={<BitcoinBalance engine={engine} variant="inherit" />}
              setup={
                recovering ? (
                  <RecoveryModeNotice />
                ) : (
                  <WalletSetupWizard
                    idle={
                      engine.wallet === null && setupFailed ? (
                        <WalletSetupRetry engine={engine} />
                      ) : null
                    }
                  />
                )
              }
              swaps={<ExtensionActivity engine={engine} />}
            />
          ) : usesExtension && engine.wallet === null ? null : (
            <SwapPage engine={engine} />
          )}
        </Box>
      </BrowserAppShell>
    </>
  );
}

function makerConnectionPresentation(view: MakerOfferView): {
  connection: string;
  quote: string;
  color: "default" | "success" | "warning" | "error";
  detail: string | null;
} {
  const none = "—";
  switch (view.type) {
    case "quoted":
      return {
        connection: "Connected",
        quote: "Received",
        color: "success",
        detail: null,
      };
    case "requesting":
      return {
        connection: "Connected",
        quote: "Requesting",
        color: "success",
        detail: null,
      };
    case "starting":
    case "approving":
      return {
        connection: "Connected",
        quote: "Swap starting",
        color: "success",
        detail: null,
      };
    case "subscribing":
      return {
        connection: "Subscribing",
        quote: none,
        color: "warning",
        detail: null,
      };
    case "subscribed":
      return {
        connection: "Subscribed, waiting for connection",
        quote: none,
        color: "warning",
        detail: null,
      };
    case "dialing":
      return {
        connection: "Connecting",
        quote: none,
        color: "warning",
        detail: null,
      };
    case "failed":
      return {
        connection: "Failed",
        quote: none,
        color: "error",
        detail: view.error,
      };
    case "disconnected":
      return {
        connection: "Offline",
        quote: none,
        color: "error",
        detail:
          view.nextAttemptAtMs == null
            ? null
            : `Reconnecting at ${new Date(view.nextAttemptAtMs).toLocaleTimeString()}`,
      };
    case "idle":
      return {
        connection: "No maker",
        quote: none,
        color: "default",
        detail: null,
      };
  }
}

function WalletPage({ engine }: { engine: EngineState }) {
  const network = useBrowserSelector((state) => state.browserTaker.network);
  const [view, setView] = useState<WalletPageView>("overview");
  const walletSyncing = walletIsSyncing(
    engine.wallet != null,
    engine.activeWalletOperation,
  );

  if (view === "recovery") {
    return (
      <Box sx={WALLET_COLUMN_SX}>
        <Box>
          <Typography component="h2" variant="h5" fontWeight={700}>
            Back up recovery phrase
          </Typography>
          <Typography variant="body1" color="text.secondary" sx={{ mt: 0.5 }}>
            Write down this phrase and keep it offline. It is the only way to
            recover the wallet if this browser loses its data.
          </Typography>
        </Box>
        {engine.wallet?.mnemonic == null ? (
          <Empty>wallet not ready</Empty>
        ) : (
          <SeedPhraseDisplay
            seed={engine.wallet.mnemonic}
            spoilerText="Reveal recovery phrase"
          />
        )}
        <Button
          variant="contained"
          size="large"
          onClick={() => setView("overview")}
          disabled={engine.wallet == null}
          sx={{ alignSelf: { xs: "stretch", sm: "flex-start" }, minWidth: 160 }}
        >
          Done
        </Button>
      </Box>
    );
  }

  const fullScan = (
    <EngineButton
      engine={engine}
      testId="wallet-sync"
      variant="text"
      disabled={engine.wallet == null}
      loading={walletSyncing}
      sx={{ minWidth: 0, px: 1, mr: -1, color: "text.primary" }}
      command={() => ({ cmd: "full_scan_wallet" })}
    >
      {walletSyncing ? "Scanning…" : "Full scan"}
    </EngineButton>
  );
  const fastSync = (
    <EngineButton
      engine={engine}
      testId="wallet-fast-sync"
      variant="text"
      disabled={engine.wallet == null}
      loading={walletSyncing}
      startIcon={<SyncIcon />}
      sx={{
        minWidth: 0,
        px: 1,
        ml: -1,
        color: "text.secondary",
        fontWeight: 400,
        "& .MuiButton-startIcon": { ml: 0 },
      }}
      command={() => ({ cmd: "sync_wallet" })}
    >
      {engine.bitcoin == null
        ? "Sync"
        : `Chain height: ${engine.bitcoin.chain_height}`}
    </EngineButton>
  );
  const secrets = (
    <>
      <Button
        variant="text"
        disabled={engine.wallet == null}
        onClick={() => setView("recovery")}
        data-testid="wallet-recovery-open"
        startIcon={<SecretChip icon={<KeyOutlined fontSize="small" />} />}
        endIcon={<ChevronRightIcon />}
        sx={SECRET_ROW_SX}
      >
        <SecretRowText
          title="View recovery phrase"
          detail="BIP39 recovery phrase of your Bitcoin wallet"
        />
      </Button>
      <PromiseInvokeButton
        variant="text"
        contextRequirement={false}
        disabled={engine.wallet == null}
        onInvoke={async () => {
          if (engine.wallet == null) throw new Error("Open a wallet first");
          await downloadWalletBackup(network, engine.wallet.fingerprint);
        }}
        startIcon={<SecretChip icon={<DownloadOutlined fontSize="small" />} />}
        endIcon={<ChevronRightIcon />}
        data-testid="wallet-backup-download"
        sx={SECRET_ROW_SX}
      >
        <SecretRowText
          title="Download backup file"
          detail="Unencrypted .zip file with your recovery phrase and swap data. Keep it as safe as the recovery phrase."
        />
      </PromiseInvokeButton>
    </>
  );

  return (
    <Box sx={WALLET_LAYOUT_SX}>
      <Box data-testid="wallet-pane" sx={{ display: "contents" }}>
        <WalletPane
          engine={engine}
          fullScan={fullScan}
          fastSync={fastSync}
          secrets={secrets}
        />
      </Box>
      <Box
        sx={{
          gridArea: "history",
          minWidth: 0,
          display: "flex",
          flexDirection: "column",
          gap: { xs: 3, md: 4 },
        }}
      >
        <WalletActivityPane engine={engine} />
        <PastSwaps engine={engine} />
      </Box>
    </Box>
  );
}

const WALLET_LAYOUT_SX = {
  width: "100%",
  display: "grid",
  alignItems: "stretch",
  gap: { xs: 2, md: 3 },
  gridTemplateColumns: {
    xs: "minmax(0, 1fr)",
    md: "minmax(0, 3fr) minmax(0, 2fr)",
  },
  gridTemplateAreas: {
    xs: '"balance" "receive" "secrets" "history"',
    md: '"balance secrets" "receive secrets" "history history"',
  },
} as const;

const WALLET_COLUMN_SX = {
  width: "100%",
  maxWidth: "40rem",
  display: "flex",
  flexDirection: "column",
  gap: 3,
} as const;

const SECRET_ROW_SX = {
  width: "100%",
  justifyContent: "flex-start",
  gap: 1.5,
  px: 2,
  py: 1.5,
  borderRadius: 0,
  color: "text.primary",
  textAlign: "left",
  "& .MuiButton-startIcon": { m: 0 },
  "& .MuiButton-endIcon": { ml: "auto", color: "text.secondary" },
  "&.Mui-disabled": { opacity: 0.55 },
} as const;

function SecretChip({ icon }: { icon: React.ReactNode }) {
  return (
    <Box
      component="span"
      aria-hidden
      sx={(theme) => ({
        width: 40,
        height: 40,
        flexShrink: 0,
        display: "grid",
        placeItems: "center",
        borderRadius: "50%",
        color: theme.palette.mode === "dark" ? "#ffc043" : "#8a5a00",
        bgcolor:
          theme.palette.mode === "dark"
            ? "rgba(255, 192, 67, 0.14)"
            : "#fff4dc",
      })}
    >
      {icon}
    </Box>
  );
}

function DiagnosticsChip() {
  return (
    <Box
      component="span"
      aria-hidden
      sx={{
        width: 40,
        height: 40,
        flexShrink: 0,
        display: "grid",
        placeItems: "center",
        borderRadius: "50%",
        color: "text.primary",
        bgcolor: "action.selected",
      }}
    >
      <MonitorHeartOutlined fontSize="small" />
    </Box>
  );
}

function SecretRowText({ title, detail }: { title: string; detail: string }) {
  return (
    <Box
      component="span"
      sx={{ display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 }}
    >
      <Typography component="span" fontWeight={700}>
        {title}
      </Typography>
      <Tooltip title={detail}>
        <HelpOutlineIcon
          aria-label={detail}
          fontSize="small"
          sx={{ color: "text.secondary" }}
        />
      </Tooltip>
    </Box>
  );
}

type SwapSetupState = {
  seenSwapCardIds: ReadonlySet<string>;
  hiddenGeneration: number;
  revealed: boolean;
};

function WalletSetupRetry({ engine }: { engine: EngineState }) {
  const { esploraUrl } = useBrowserSelector(selectEndpoints);
  const syncServers = useBrowserSelector(selectSyncServers);
  const network = useBrowserSelector((state) => state.browserTaker.network);
  const confirmations = useBrowserSelector(
    (state) => state.browserTaker.moneroLockConfirmations,
  );
  const onChainBackup = useBrowserSelector(
    (state) => state.browserTaker.onChainBackup,
  );
  return (
    <Box
      sx={{
        p: { xs: 2.5, sm: 3.5 },
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        flexWrap: "wrap",
        gap: 2,
      }}
    >
      <Typography color="text.secondary">
        Wallet setup did not finish.
      </Typography>
      <EngineButton
        engine={engine}
        testId="wallet-setup-retry"
        command={() =>
          setupWalletCommand(
            esploraUrl,
            syncServers,
            network,
            confirmations,
            onChainBackup,
            null,
          )
        }
      >
        Try again
      </EngineButton>
    </Box>
  );
}

function PreRunSwaps({ engine }: { engine: EngineState }) {
  const swaps = useBrowserSelector((state) => state.browserSwaps);
  const preRun = Object.values(swaps.startFlows).filter(
    (flow) => flow.request.step.type !== "Run",
  );
  const stopped = useMemo(() => selectStoppedSetups(swaps), [swaps]);
  return (
    <>
      {preRun.map((flow) => (
        <SwapStartPane
          key={flow.swap_id}
          engine={engine}
          view={{
            type:
              flow.request.step.type === "Approve" ? "approving" : "starting",
            flow,
          }}
        />
      ))}
      {stopped.map(({ swapId }) => (
        <SwapSetupStopped key={swapId} swapId={swapId} />
      ))}
    </>
  );
}

const PROMPT_CLOSE_DELAY_MS = 1_500;

function heldStartStep(start: WebsiteStart | null): 1 | 2 | 3 {
  if (start === null || start.step === "starting") return 3;
  return start.step === "deposit" ? 2 : 1;
}

function PromptWindow({ engine }: { engine: EngineState }) {
  const review = useSyncExternalStore(
    subscribeWebsiteControl,
    websiteControlSnapshot,
    websiteControlSnapshot,
  );
  const deposit = useSyncExternalStore(
    subscribeWebsiteStart,
    websiteStartSnapshot,
    websiteStartSnapshot,
  );
  const setup = useBrowserSelector((state) =>
    selectStartBeforeLock(state.browserSwaps),
  );
  const setupError = useBrowserSelector(
    (state) => selectFirstSwapSetupError(state.browserSwaps) !== null,
  );
  const pending = review !== null || deposit !== null || setup || setupError;
  const confirming = useBrowserSelector((state) =>
    selectStartConfirming(state.browserSwaps),
  );
  const stopped = engine.lifecycle.phase === "dead";
  const [opened, setOpened] = useState(false);
  if (pending && !opened) setOpened(true);
  const [shownStep, setShownStep] = useState(() => heldStartStep(deposit));
  const liveStep = heldStartStep(deposit);
  if (!stopped && (deposit !== null || setup) && shownStep !== liveStep)
    setShownStep(liveStep);
  const swaps = useBrowserSelector((state) => state.browserSwaps);
  const visible = stopped
    ? ""
    : visibleQuestionIds({ review, start: deposit, swaps }).join(" ");
  const reported = useRef(new Set<string>());
  useEffect(() => {
    const fresh = visible
      .split(" ")
      .filter((id) => id !== "" && !reported.current.has(id));
    if (fresh.length === 0) return;
    for (const id of fresh) reported.current.add(id);
    reportShownSteps(fresh).catch((error: unknown) => {
      console.error(
        "Could not report the steps of the extension dialog",
        error,
      );
    });
  }, [visible]);
  useEffect(() => {
    if (pending || stopped) return;
    const timer = setTimeout(() => {
      closeIdlePrompt().catch((error: unknown) => {
        console.error("Could not close the extension dialog", error);
      });
    }, PROMPT_CLOSE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [pending, stopped]);

  return (
    <Box
      data-testid="prompt-window"
      sx={{
        height: "100dvh",
        overflow: "hidden",
        bgcolor: "background.default",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Box
        sx={{ ...promptContentSx, display: "flex", flexDirection: "column" }}
      >
        {engine.lifecycle.phase === "dead" ? (
          <PromptEngineStopped
            reason={engine.lifecycle.death.reason}
            step={shownStep}
          />
        ) : (
          <>
            <CaptchaDialogs onlyRequired />
            <SwapSetupErrors />
            {review !== null && <WebsiteControlDialog />}
            <WebsiteStartPane engine={engine} />
            <PreRunSwaps engine={engine} />
            {(!pending || (confirming && !setupError)) && (
              <Box
                data-testid="prompt-window-status"
                sx={{
                  flex: 1,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 2,
                }}
              >
                <CircularProgress size={28} color="inherit" />
                <Typography fontWeight={500}>
                  {confirming
                    ? "Waiting for the maker to confirm the swap..."
                    : opened
                      ? "Closing extension dialog..."
                      : "Opening extension dialog..."}
                </Typography>
              </Box>
            )}
          </>
        )}
      </Box>
    </Box>
  );
}

function PromptEngineStopped({
  reason,
  step,
}: {
  reason: string;
  step: 1 | 2 | 3;
}) {
  const [openError, setOpenError] = useState<string | null>(null);
  const open = () => {
    setOpenError(null);
    openMoksha().catch((failure: unknown) =>
      setOpenError(
        failure instanceof Error ? failure.message : String(failure),
      ),
    );
  };
  return (
    <SwapStepFrame
      testId="prompt-engine-stopped"
      step={step}
      title={ENGINE_STOPPED_TITLE}
      footer={
        <Button
          variant="contained"
          data-testid="prompt-open-wallet"
          onClick={open}
        >
          Open wallet
        </Button>
      }
    >
      <CrashStorageWarning />
      <Alert severity="error">
        <EngineDeathReason reason={reason} />
      </Alert>
      <Typography color="text.secondary">{ENGINE_STOPPED_SWAPS}</Typography>
      {openError !== null && <Alert severity="error">{openError}</Alert>}
    </SwapStepFrame>
  );
}

export function ExtensionActivity({ engine }: { engine: EngineState }) {
  return (
    <Box
      sx={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 3 }}
    >
      <AutoResumeFailure />
      <SwapDriverRegistryFailure />
      <SwapSetupErrors />
      <WebsiteStartPane engine={engine} />
      <PreRunSwaps engine={engine} />
      <SwapCards engine={engine} ref={null} />
      <ResumableSwaps engine={engine} />
    </Box>
  );
}

export function SwapPage({ engine }: { engine: EngineState }) {
  const { maker } = useBrowserSelector(selectEndpoints);
  const dispatch = useAppDispatch();
  const startError = useBrowserSelector(
    (state) => state.browserSwaps.websiteStart.error,
  );
  const setStartError = (error: SwapSetupErrorKind | null) =>
    dispatch(swapStartErrorChanged(error));
  const requestedEstimatesRef = useRef<
    Partial<Record<BitcoinLockEstimatePurpose, string>>
  >({});
  const offerView = useBrowserSelector(selectMakerOfferView);
  const captchaChallenge = useBrowserSelector(
    (state) =>
      state.browserTaker.captchaChallenges.find(
        (challenge) => challenge.required,
      ) ?? null,
  );
  const makerSubscription = useBrowserSelector(
    (state) => state.browserTaker.makerSubscription,
  );
  const startView =
    offerView.type === "starting" || offerView.type === "approving"
      ? offerView
      : null;
  const swaps = useBrowserSelector((state) => state.browserSwaps);
  const swapCardIds = useMemo(() => selectSwapCardIds(swaps), [swaps]);
  const stoppedSetups = useMemo(() => selectStoppedSetups(swaps), [swaps]);
  const swapCardsRef = useRef<HTMLDivElement>(null);
  const savedSetupView = useBrowserSelector(
    (state) => state.browserSwaps.swapSetupView,
  );
  const [setup, setSetup] = useState<SwapSetupState>(() => ({
    seenSwapCardIds: new Set(savedSetupView.seenSwapCardIds),
    hiddenGeneration: savedSetupView.hiddenGeneration,
    revealed: savedSetupView.revealed,
  }));
  const [offeredGeneration, setOfferedGeneration] = useState<number | null>(
    savedSetupView.offeredGeneration,
  );
  const restoredGeneration = useRef(setup.hiddenGeneration);
  useEffect(() => {
    dispatch(
      swapSetupViewSaved({
        seenSwapCardIds: [...setup.seenSwapCardIds],
        hiddenGeneration: setup.hiddenGeneration,
        revealed: setup.revealed,
        offeredGeneration,
      }),
    );
  }, [dispatch, setup, offeredGeneration]);

  const startedHere = new Set(
    Object.values(swaps.startFlows).map((flow) => flow.swap_id),
  );
  if (
    swapCardIds.some(
      (swapId) =>
        !setup.seenSwapCardIds.has(swapId) &&
        swapCardHidesSetup({
          startedHere: startedHere.has(swapId),
          driverRunning: swaps.drivers[swapId]?.phase != null,
          choosingOffer: startView != null,
          holdingStart: swaps.websiteStart.held,
        }),
    )
  ) {
    setSetup({
      seenSwapCardIds: new Set(swapCardIds),
      hiddenGeneration: setup.hiddenGeneration + 1,
      revealed: false,
    });
  }

  useEffect(() => {
    const cards = swapCardsRef.current;
    if (
      setup.hiddenGeneration === 0 ||
      setup.hiddenGeneration === restoredGeneration.current ||
      cards == null
    ) {
      return;
    }
    cards.scrollIntoView({ block: "start", behavior: "smooth" });
    cards.focus({ preventScroll: true });
  }, [setup.hiddenGeneration]);

  useEffect(() => {
    if (setup.hiddenGeneration === 0) {
      return;
    }
    const timer = setTimeout(
      () => setOfferedGeneration(setup.hiddenGeneration),
      NEW_SWAP_BUTTON_DELAY_MS,
    );
    return () => clearTimeout(timer);
  }, [setup.hiddenGeneration]);

  const setupVisibility = swapSetupVisibility({
    settingUp: startView != null || stoppedSetups.length > 0,
    swapRunning: selectAnySwapDriverLive(swaps),
    revealed: setup.revealed,
    hiddenGeneration: setup.hiddenGeneration,
    offeredGeneration,
  });
  const captchaPane =
    captchaChallenge != null ? (
      <Box sx={{ display: "grid", gap: 2, justifyItems: "center" }}>
        <Typography color="text.secondary">
          Complete the CAPTCHA to go on.
        </Typography>
        <Button
          variant="contained"
          data-testid="captcha-solve"
          onClick={() => dispatch(captchaReopened())}
        >
          Solve CAPTCHA
        </Button>
      </Box>
    ) : null;
  const setupBox =
    setupVisibility !== "widget" ? null : (
      <SwapFlowCard
        disabledReason={
          offerView.type === "quoted" && offerView.quote.max_quantity === 0
            ? "This maker has no available funds right now. Check back in a few hours"
            : undefined
        }
      >
        {offerView.type === "quoted" &&
        engine.wallet != null &&
        captchaChallenge == null ? (
          <SwapSetupWidget
            mode="live"
            engine={engine}
            quote={offerView.quote}
            setStartError={setStartError}
            requestedEstimatesRef={requestedEstimatesRef}
          />
        ) : (
          <SwapSetupOverlay
            content={
              engine.wallet == null ? (
                <Alert
                  severity="info"
                  action={
                    <Button
                      color="inherit"
                      size="small"
                      {...(usesExtension
                        ? { onClick: openExtensionWallet }
                        : { href: "#wallet" })}
                    >
                      Open wallet
                    </Button>
                  }
                >
                  <AlertTitle>Wallet required</AlertTitle>
                  Create or restore a wallet before choosing an amount or
                  requesting a quote.
                </Alert>
              ) : captchaPane != null ? (
                captchaPane
              ) : offerView.type === "requesting" ? (
                <CircularProgressWithSubtitle description="Connected, requesting quote…" />
              ) : offerView.type === "subscribing" ? (
                <CircularProgressWithSubtitle description="Subscribing to the maker…" />
              ) : offerView.type === "failed" ? (
                <Alert
                  severity="error"
                  data-testid="maker-subscription-error"
                  action={
                    <Button
                      color="inherit"
                      size="small"
                      onClick={() =>
                        dispatch(makerSubscriptionRetryRequested())
                      }
                    >
                      Retry
                    </Button>
                  }
                >
                  <AlertTitle>Could not subscribe to the maker</AlertTitle>
                  {offerView.error}
                </Alert>
              ) : offerView.type === "dialing" ? (
                <CircularProgressWithSubtitle description="Connecting to maker…" />
              ) : offerView.type === "subscribed" ? (
                <Alert severity="info" data-testid="maker-subscribed">
                  Subscribed; waiting for the maker connection status.
                </Alert>
              ) : offerView.type === "disconnected" ? (
                <Box data-testid="maker-disconnected">
                  <MakerRedialCountdown
                    deadlineMs={offerView.nextAttemptAtMs}
                    onRetry={() => dispatch(makerSubscriptionRetryRequested())}
                  />
                </Box>
              ) : null
            }
          >
            <SwapSetupWidget mode="placeholder" />
          </SwapSetupOverlay>
        )}
      </SwapFlowCard>
    );

  return (
    <Box
      sx={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        justifyContent: "flex-start",
        gap: 4,
      }}
    >
      <PreRunSwaps engine={engine} />
      {setupBox}
      <SwapTutorial active={setupBox != null && engine.wallet != null} />
      {setupBox == null && captchaPane != null ? (
        <SwapContentBox minHeight="auto" maxWidth="32rem">
          {captchaPane}
        </SwapContentBox>
      ) : null}
      <SwapSetupErrors
        startError={startError}
        onStartErrorClosed={() => setStartError(null)}
        onShowSetup={() =>
          setSetup((current) => ({ ...current, revealed: true }))
        }
      />
      <AutoResumeFailure />
      <SwapDriverRegistryFailure />
      <SwapCards engine={engine} ref={swapCardsRef} />
      {setupVisibility === "new-swap-button" ? (
        <Button
          variant="outlined"
          data-testid="swap-new"
          onClick={() =>
            setSetup((current) => ({ ...current, revealed: true }))
          }
          sx={{ alignSelf: "center", minHeight: 44, px: 2.5 }}
        >
          Start another swap
        </Button>
      ) : null}
      <Box sx={{ width: "100%", maxWidth: SWAP_CONTENT_MAX_WIDTH, mx: "auto" }}>
        <ResumableSwaps engine={engine} />
      </Box>
    </Box>
  );
}

type SwapSetupWidgetProps =
  | { mode: "placeholder" }
  | {
      mode: "live";
      engine: EngineState;
      quote: BidQuote;
      setStartError: (error: SwapSetupErrorKind | null) => void;
      requestedEstimatesRef: React.RefObject<
        Partial<Record<BitcoinLockEstimatePurpose, string>>
      >;
    };

type FractionEstimate = {
  purpose: BitcoinLockEstimatePurpose;
  testId: string;
  expectedEntered: number | null;
  estimate: BitcoinLockAmountEstimate | null;
};

type DepositView = {
  depositSats: number;
  balanceSats: number;
  pendingSats: number;
  lockSats: number;
  feeSats: number;
  address: string;
  canContinue: boolean;
};

type LiveSwapSetupView = {
  engine: EngineState;
  quote: BidQuote;
  walletStatus: EngineState["bitcoin"];
  bitcoinAmountInput: string;
  selectedAmount: BitcoinLockAmountEstimate | null;
  amountEstimate: BitcoinLockAmountEstimate | null;
  amountValidationError: string | null;
  amountIsValid: boolean;
  amountEstimateError: string | null;
  amountEstimateIsPending: boolean;
  swapIsValid: boolean;
  depositNeeded: boolean;
  startPending: boolean;
  setStartPending: (pending: boolean) => void;
  estimatedReceivePiconero: number | null;
  minEstimate: BitcoinLockAmountEstimate | null;
  makerMaximum: BitcoinLockAmountEstimate | null;
  fractionEstimates: FractionEstimate[];
  maker: string;
  network: BitcoinNetwork;
  moneroNode: string;
  moneroAddress: string;
  bitcoinRefundAddress: string;
  setStartError: (error: SwapSetupErrorKind | null) => void;
  selectQuickAmount: (estimate: BitcoinLockAmountEstimate) => void;
  setBitcoinAmount: (amount: string) => void;
  setReceiveAddress: (address: string) => void;
  setRefundAddress: (address: string) => void;
};

function SwapSetupWidget(props: SwapSetupWidgetProps) {
  if (props.mode === "placeholder") {
    return <SwapSetupWidgetView live={null} />;
  }

  return (
    <LiveSwapSetupWidget
      engine={props.engine}
      quote={props.quote}
      setStartError={props.setStartError}
      requestedEstimatesRef={props.requestedEstimatesRef}
    />
  );
}

function LiveSwapSetupWidget({
  engine,
  quote,
  setStartError,
  requestedEstimatesRef,
}: {
  engine: EngineState;
  quote: BidQuote;
  setStartError: (error: SwapSetupErrorKind | null) => void;
  requestedEstimatesRef: React.RefObject<
    Partial<Record<BitcoinLockEstimatePurpose, string>>
  >;
}) {
  const dispatch = useAppDispatch();
  const {
    maker,
    moneroNode,
    moneroAddress,
    bitcoinRefundAddress = "",
  } = useBrowserSelector(selectEndpoints);
  const network = useBrowserSelector((state) => state.browserTaker.network);
  const bitcoinAmountInput = useBrowserSelector(
    (state) => state.browserTaker.bitcoinAmountInput,
  );
  const [amountClearedAt, setAmountClearedAt] = useState<number | null>(null);
  const selectedAmount = useBrowserSelector(
    (state) => state.browserTaker.selectedBitcoinLockAmount,
  );
  const startPending = useBrowserSelector(
    (state) => state.browserSwaps.websiteStart.held,
  );
  const amountEstimates = useBrowserSelector(
    (state) => state.browserTaker.bitcoinLockEstimates,
  );
  const amountEstimateStatus = useBrowserSelector(
    (state) =>
      state.browserTaker.bitcoinLockEstimateStatus[
        BitcoinLockEstimatePurpose.Entered
      ],
  );
  const enteredSats = parseBtcToSats(bitcoinAmountInput);
  const walletStatus = engine.bitcoin;
  const enteredEstimate = amountEstimates[BitcoinLockEstimatePurpose.Entered];
  const amountEstimate =
    selectedAmount?.entered_sats === enteredSats
      ? selectedAmount
      : enteredEstimate?.entered_sats === enteredSats
        ? enteredEstimate
        : null;
  const amountEstimateError =
    amountEstimate == null && amountEstimateStatus.type === "failed"
      ? amountEstimateStatus.error
      : null;
  const amountIsValid =
    walletStatus != null &&
    amountEstimateIsValid(amountEstimate, quote, walletStatus);
  const amountValidationError =
    bitcoinAmountInput === ""
      ? null
      : enteredSats == null
        ? "Enter a plain BTC amount with no more than 8 decimal places."
        : enteredSats <= BITCOIN_DUST_SATS
          ? "Enter more than the Bitcoin dust amount."
          : amountEstimateError != null
            ? "Could not estimate Bitcoin fees."
            : amountEstimate != null && walletStatus != null
              ? amountEstimateValidationError(
                  amountEstimate,
                  quote,
                  walletStatus,
                )
              : null;
  const amountEstimateIsPending =
    enteredSats != null &&
    enteredSats > BITCOIN_DUST_SATS &&
    amountEstimate == null &&
    amountEstimateStatus.type === "pending";
  const swapIsValid =
    amountIsValid && (usesExtension || moneroAddress.trim() !== "");
  const withinBalance =
    walletStatus != null &&
    lockWithinWalletBudget(amountEstimate, walletStatus);
  const depositNeeded = swapIsValid && !withinBalance;
  const estimatedReceivePiconero =
    amountEstimate != null && quote.price > 0
      ? Math.floor((amountEstimate.lock_sats / quote.price) * 1_000_000_000_000)
      : null;
  const minEstimate = amountEstimates[BitcoinLockEstimatePurpose.Min] ?? null;
  const makerMaximumEstimate = amountEstimates[BitcoinLockEstimatePurpose.Max];
  const makerMaximum =
    makerMaximumEstimate?.lock_sats === quote.max_quantity
      ? makerMaximumEstimate
      : null;
  const maxEstimate =
    walletStatus == null
      ? null
      : maximumEstimate(walletStatus, quote, makerMaximum);
  const fractionEstimates: FractionEstimate[] = [
    {
      percentage: 25 as const,
      purpose: BitcoinLockEstimatePurpose.Quarter,
      testId: "swap-amount-25",
    },
    {
      percentage: 50 as const,
      purpose: BitcoinLockEstimatePurpose.Half,
      testId: "swap-amount-50",
    },
    {
      percentage: 75 as const,
      purpose: BitcoinLockEstimatePurpose.ThreeQuarters,
      testId: "swap-amount-75",
    },
  ].map((button) => ({
    ...button,
    expectedEntered:
      makerMaximum == null
        ? null
        : roundPresetSats(
            fractionOfMaximum(makerMaximum.entered_sats, button.percentage),
            "down",
            minEstimate?.lock_sats === quote.min_quantity
              ? minEstimate.entered_sats
              : quote.min_quantity,
            makerMaximum.entered_sats,
          ),
    estimate: amountEstimates[button.purpose] ?? null,
  }));

  const swapRunning = useBrowserSelector((state) =>
    selectAnySwapDriverLive(state.browserSwaps),
  );
  useWalletAutoSync({ engine, depositOpen: false, swapRunning });

  useEffect(() => {
    requestedEstimatesRef.current = {};
  }, [requestedEstimatesRef, walletStatus]);

  useEffect(() => {
    if (walletStatus == null) {
      return;
    }

    const statusKey = `${walletStatus.chain_height}:${walletStatus.max_giveable_sats}:${walletStatus.max_giveable_fee_sats}`;
    const request = (
      purpose: BitcoinLockEstimatePurpose,
      amountKey: string,
      input: Parameters<typeof requestBitcoinLockEstimate>[1],
    ) => {
      const key = `${statusKey}:${amountKey}`;
      if (requestedEstimatesRef.current[purpose] === key) {
        return;
      }
      requestedEstimatesRef.current[purpose] = key;
      requestBitcoinLockEstimate(purpose, input);
    };

    if (
      enteredSats != null &&
      enteredSats > BITCOIN_DUST_SATS &&
      selectedAmount?.entered_sats !== enteredSats
    ) {
      request(BitcoinLockEstimatePurpose.Entered, `entered:${enteredSats}`, {
        type: "Entered",
        content: { entered_sats: enteredSats },
      });
    }
    if (quote.min_quantity > BITCOIN_DUST_SATS) {
      request(BitcoinLockEstimatePurpose.Min, `locked:${quote.min_quantity}`, {
        type: "Locked",
        content: { lock_sats: quote.min_quantity },
      });
    }
    if (quote.max_quantity > BITCOIN_DUST_SATS) {
      request(BitcoinLockEstimatePurpose.Max, `locked:${quote.max_quantity}`, {
        type: "Locked",
        content: { lock_sats: quote.max_quantity },
      });
    }

    for (const button of fractionEstimates) {
      const fraction = button.expectedEntered;
      if (fraction == null || fraction <= BITCOIN_DUST_SATS) {
        continue;
      }
      request(button.purpose, `entered:${fraction}`, {
        type: "Entered",
        content: { entered_sats: fraction },
      });
    }
  }, [
    enteredSats,
    fractionEstimates,
    quote,
    requestedEstimatesRef,
    selectedAmount?.entered_sats,
    walletStatus,
  ]);

  const defaultEstimate =
    maxEstimate == null
      ? null
      : maxEstimate.lock_sats > 0
        ? maxEstimate
        : minEstimate?.lock_sats === quote.min_quantity
          ? minEstimate
          : null;

  useEffect(() => {
    if (
      bitcoinAmountInput.trim() === "" &&
      selectedAmount == null &&
      defaultEstimate != null
    ) {
      const selectDefault = () =>
        dispatch(
          bitcoinQuickAmountSelected({
            input: formatSatsForBtcInput(defaultEstimate.entered_sats),
            estimate: defaultEstimate,
          }),
        );
      return scheduleDefaultAmount(amountClearedAt, selectDefault);
    }
  }, [
    amountClearedAt,
    bitcoinAmountInput,
    dispatch,
    defaultEstimate,
    selectedAmount,
  ]);

  const live: LiveSwapSetupView = {
    engine,
    quote,
    walletStatus,
    bitcoinAmountInput,
    selectedAmount,
    amountEstimate,
    amountValidationError,
    amountIsValid,
    amountEstimateError,
    amountEstimateIsPending,
    swapIsValid,
    depositNeeded,
    startPending,
    setStartPending: (held) => dispatch(websiteStartHeld(held)),
    estimatedReceivePiconero,
    minEstimate,
    makerMaximum,
    fractionEstimates,
    maker,
    network,
    moneroNode,
    moneroAddress,
    bitcoinRefundAddress,
    setStartError,
    selectQuickAmount: (estimate) => {
      dispatch(
        bitcoinQuickAmountSelected({
          input: formatSatsForBtcInput(estimate.entered_sats),
          estimate,
        }),
      );
    },
    setBitcoinAmount: (amount) => {
      setAmountClearedAt(amount.trim() === "" ? Date.now() : null);
      dispatch(setBitcoinAmountInput(amount));
    },
    setReceiveAddress: (address) => dispatch(setMoneroAddress(address)),
    setRefundAddress: (address) => dispatch(setBitcoinRefundAddress(address)),
  };

  return <SwapSetupWidgetView live={live} />;
}

function SwapSetupWidgetView({ live }: { live: LiveSwapSetupView | null }) {
  const [highlightMissing, setHighlightMissing] = useState(false);
  const [validationAnchor, setValidationAnchor] = useState<HTMLElement | null>(
    null,
  );
  const moneroValidation = useAddressValidation(
    live?.engine.run,
    "validate_monero_address",
    usesExtension ? "" : (live?.moneroAddress ?? ""),
    live?.network,
  );
  const refundValidation = useAddressValidation(
    live?.engine.run,
    "validate_bitcoin_address",
    usesExtension ? "" : (live?.bitcoinRefundAddress ?? ""),
    live?.network,
  );
  const moneroAddressValid = moneroValidation.valid;
  const moneroAddressValidating = moneroValidation.pending;
  const bitcoinRefundAddressValid =
    live?.bitcoinRefundAddress.trim() === "" || refundValidation.valid === true;
  const bitcoinRefundAddressValidating = refundValidation.pending;
  const [refundInfoOpen, setRefundInfoOpen] = useState(false);
  const amountMissing = highlightMissing && live != null && !live.amountIsValid;
  const moneroAddressMissing =
    !usesExtension &&
    highlightMissing &&
    live != null &&
    live.moneroAddress.trim() === "";
  const moneroAddressInvalid =
    !usesExtension &&
    live != null &&
    live.moneroAddress.trim() !== "" &&
    moneroAddressValid === false;
  const addressesAreValid =
    usesExtension ||
    (moneroAddressValid === true &&
      !moneroAddressValidating &&
      bitcoinRefundAddressValid &&
      !bitcoinRefundAddressValidating);
  const formIsValid = live?.swapIsValid === true && addressesAreValid;
  const startLabel = usesExtension
    ? "Continue in extension"
    : "Swap BTC for XMR";
  const held = useBrowserSelector(
    (state) => state.browserSwaps.websiteStart.held,
  );
  const validationMessage =
    live == null
      ? null
      : live.bitcoinAmountInput.trim() === ""
        ? "Enter the Bitcoin amount you want to swap."
        : !usesExtension && live.moneroAddress.trim() === ""
          ? "Enter the Monero address you want to receive your XMR at."
          : moneroAddressInvalid
            ? moneroValidation.error
            : refundValidation.valid === false
              ? refundValidation.error
              : (live.amountEstimateError ??
                live.amountValidationError ??
                (moneroAddressValidating || bitcoinRefundAddressValidating
                  ? "Checking the receiving and refund addresses…"
                  : live.walletStatus == null
                    ? "Waiting for the Bitcoin wallet balance…"
                    : "Estimating the Bitcoin network fee…"));

  return (
    <SwapSetupForm>
      <Box
        sx={{
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          px: 0.5,
        }}
      >
        <Typography component="h1" variant="h5" fontWeight={700}>
          Atomic Swap
        </Typography>
        <Typography variant="body2" color="text.secondary">
          Bitcoin to Monero
        </Typography>
      </Box>
      <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
        <AssetPanel tutorialTarget="amount">
          <Typography variant="body2" color="text.secondary" fontWeight={500}>
            You pay
          </Typography>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
            <Tooltip
              title={
                live?.amountValidationError ??
                (live?.amountEstimateIsPending
                  ? "Estimating Bitcoin fees…"
                  : "")
              }
              placement="top-start"
              describeChild
              slotProps={{
                tooltip: { sx: { whiteSpace: "nowrap", maxWidth: "none" } },
              }}
            >
              <TextField
                fullWidth
                variant="standard"
                placeholder="0.00"
                value={live?.bitcoinAmountInput ?? "0.00"}
                disabled={live == null}
                error={live?.amountValidationError != null || amountMissing}
                onChange={
                  live == null
                    ? undefined
                    : (event) => live.setBitcoinAmount(event.target.value)
                }
                slotProps={{
                  input: { disableUnderline: true },
                  htmlInput: {
                    "aria-label": "Bitcoin amount (fees included)",
                    ...(live == null ? {} : { "data-testid": "swap-sats" }),
                  },
                }}
                sx={{
                  minWidth: 0,
                  "& .MuiInputBase-input": {
                    p: 0,
                    fontSize: {
                      xs: "clamp(1.45rem, 6.6vw, 1.65rem)",
                      sm: "2rem",
                    },
                    fontWeight: 700,
                    letterSpacing: "-0.03em",
                  },
                }}
              />
            </Tooltip>
            <AssetBadge asset="BTC" />
          </Box>
          {live?.amountEstimateError != null && (
            <ExpandableErrorDetails error={live.amountEstimateError} />
          )}
          <QuickAmountButtons live={live} />
        </AssetPanel>

        <AssetPanel tutorialTarget="receive">
          <Typography variant="body2" color="text.secondary" fontWeight={500}>
            You receive
          </Typography>
          <Box
            sx={{
              display: "flex",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 1.5,
              "& > :first-child": {
                flex: "1 0 auto",
                maxWidth: "100%",
                overflow: "visible",
                overflowWrap: "anywhere",
              },
              "& > :last-child": { marginLeft: "auto" },
            }}
          >
            <Typography
              component="div"
              sx={{
                minWidth: 0,
                flex: 1,
                overflow: "hidden",
                fontSize: {
                  xs: "clamp(1.45rem, 6.6vw, 1.65rem)",
                  sm: "2rem",
                },
                fontWeight: 700,
                letterSpacing: "-0.03em",
                color:
                  live?.estimatedReceivePiconero == null
                    ? "text.disabled"
                    : "text.primary",
              }}
            >
              {live?.estimatedReceivePiconero == null ? (
                "0.00"
              ) : (
                <>
                  ≈{` `}
                  <PiconeroAmount
                    amount={live.estimatedReceivePiconero}
                    labelStyles={{ display: "none" }}
                  />
                </>
              )}
            </Typography>
            <AssetBadge asset="XMR" />
          </Box>
        </AssetPanel>

        {!usesExtension && (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 1, pt: 2 }}>
            <Typography variant="subtitle1" component="h2" fontWeight={700}>
              To this address
            </Typography>
            <TextField
              {...swapTutorialAnchor("monero-address")}
              fullWidth
              hiddenLabel
              placeholder="Monero payout address"
              value={live?.moneroAddress ?? ""}
              disabled={live == null}
              error={moneroAddressMissing || moneroAddressInvalid}
              helperText={
                moneroAddressInvalid
                  ? "Enter a valid Monero address"
                  : undefined
              }
              onChange={
                live == null
                  ? undefined
                  : (event) => live.setReceiveAddress(event.target.value)
              }
              slotProps={{
                htmlInput: live == null ? {} : { "data-testid": "xmr-address" },
              }}
            />
            <Tooltip
              title="If the swap is refunded, the Bitcoin returns to this wallet. You can optionally set a different Bitcoin address to receive it instead."
              open={refundInfoOpen}
              onOpen={() => setRefundInfoOpen(true)}
              onClose={() => setRefundInfoOpen(false)}
            >
              <Button
                variant="text"
                size="small"
                color="inherit"
                onClick={() => setRefundInfoOpen(true)}
                endIcon={<InfoOutlinedIcon sx={{ fontSize: 14 }} />}
                sx={{
                  alignSelf: "flex-start",
                  minWidth: 0,
                  p: 0,
                  color: "text.secondary",
                  fontSize: (theme) => theme.typography.caption.fontSize,
                  fontWeight: (theme) => theme.typography.caption.fontWeight,
                  textTransform: "none",
                }}
              >
                Or, in case of a refund:
              </Button>
            </Tooltip>
            <TextField
              fullWidth
              hiddenLabel
              placeholder="Bitcoin refund address (optional)"
              value={live?.bitcoinRefundAddress ?? ""}
              disabled={live == null}
              error={refundValidation.valid === false}
              helperText={refundValidation.error ?? undefined}
              onChange={
                live == null
                  ? undefined
                  : (event) => live.setRefundAddress(event.target.value)
              }
              slotProps={{
                htmlInput:
                  live == null
                    ? {}
                    : { "data-testid": "swap-bitcoin-refund-address" },
              }}
            />
          </Box>
        )}
      </Box>
      <Box
        sx={{
          display: "flex",
          flexDirection: "column",
          gap: 0.5,
          mt: "auto",
          px: 0.5,
          color: "text.secondary",
          typography: "caption",
        }}
      >
        {live != null && (
          <Box
            data-testid="swap-lock-fee"
            sx={{ display: "flex", justifyContent: "space-between", gap: 1 }}
          >
            <span>Bitcoin Network fee, included in &quot;You pay&quot;</span>
            {live.amountEstimate != null ? (
              <SatsAmount amount={live.amountEstimate.fee_sats} />
            ) : (
              <span>Estimating…</span>
            )}
          </Box>
        )}
        <span>You will see the final amount before the swap starts.</span>
      </Box>
      <Box
        {...swapTutorialAnchor("start")}
        sx={{
          mt: "auto",
          "& .MuiButton-root": swapFlowActionSx,
        }}
      >
        {live == null ? (
          held ? (
            <HeldStartButton />
          ) : (
            <Button variant="contained" fullWidth disabled>
              {startLabel}
            </Button>
          )
        ) : !formIsValid && !live.startPending ? (
          <Button
            variant="contained"
            fullWidth
            data-testid="swap-start"
            disabled={
              live.maker.trim() === "" ||
              live.moneroNode.trim() === "" ||
              live.engine.lifecycle.phase === "dead"
            }
            onClick={(event) => {
              setHighlightMissing(true);
              setValidationAnchor(event.currentTarget);
            }}
          >
            {startLabel}
          </Button>
        ) : usesExtension ? (
          <ExtensionStartButton live={live} />
        ) : (
          <EngineButton
            engine={live.engine}
            testId="swap-start"
            fullWidth
            disabled={live.maker.trim() === "" || live.moneroNode.trim() === ""}
            command={() => startSwapCommand(live)}
            onError={live.setStartError}
          >
            Review swap
          </EngineButton>
        )}
      </Box>
      <Popover
        open={validationAnchor != null && !formIsValid}
        anchorEl={validationAnchor}
        onClose={() => setValidationAnchor(null)}
        anchorOrigin={{ vertical: "top", horizontal: "center" }}
        transformOrigin={{ vertical: "bottom", horizontal: "center" }}
        slotProps={{ paper: { sx: { maxWidth: 360, mb: 1, borderRadius: 3 } } }}
      >
        <Alert severity="error" onClose={() => setValidationAnchor(null)}>
          {validationMessage}
        </Alert>
      </Popover>
    </SwapSetupForm>
  );
}

function startSwapCommand(live: LiveSwapSetupView): Command {
  if (live.amountEstimate == null) {
    throw new Error("The Bitcoin amount has not been estimated");
  }

  return {
    cmd: "start_swap",
    args: {
      maker: makerDialAddresses(live.network),
      monero_nodes: endpointUrls(live.moneroNode),
      btc_sats: live.amountEstimate.lock_sats,
      monero_receive_address: live.moneroAddress.trim(),
      bitcoin_refund_address: live.bitcoinRefundAddress.trim() || undefined,
    },
  };
}

function websiteStartCommand(live: LiveSwapSetupView): WebsiteStartCommand {
  if (live.amountEstimate == null) {
    throw new Error("The Bitcoin amount has not been estimated");
  }

  return {
    cmd: "start_swap",
    args: {
      maker: makerDialAddresses(live.network),
      btc_sats: live.amountEstimate.lock_sats,
    },
  };
}

function WebsiteStartPane({ engine }: { engine: EngineState }) {
  const request = useSyncExternalStore(
    subscribeWebsiteStart,
    websiteStartSnapshot,
    websiteStartSnapshot,
  );
  const setup = useBrowserSelector((state) =>
    Object.values(state.browserSwaps.startFlows).some(
      (flow) => flow.request.step.type !== "Run",
    ),
  );
  if (request === null) return null;
  switch (request.step) {
    case "details":
    case "checking":
      return (
        <WebsiteAddressesStep
          key={request.id}
          engine={engine}
          request={request}
        />
      );
    case "deposit":
      return (
        <OpenWebsiteDeposit
          key={request.id}
          engine={engine}
          request={request}
        />
      );
    case "starting":
      return setup ? null : <WebsiteStartWait />;
  }
}

function WebsiteAddressesStep({
  engine,
  request,
}: {
  engine: EngineState;
  request: WebsiteStart;
}) {
  const dispatch = useAppDispatch();
  const { enqueueSnackbar } = useSnackbar();
  const { moneroAddress, bitcoinRefundAddress = "" } =
    useBrowserSelector(selectEndpoints);
  const network = useBrowserSelector((state) => state.browserTaker.network);
  const monero = useAddressValidation(
    engine.run,
    "validate_monero_address",
    moneroAddress,
    network,
  );
  const refund = useAddressValidation(
    engine.run,
    "validate_bitcoin_address",
    bitcoinRefundAddress,
    network,
  );
  const [refundToAddress, setRefundToAddress] = useState(
    bitcoinRefundAddress.trim() !== "",
  );
  const [refundChosen, setRefundChosen] = useState(false);
  const checking = request.step === "checking";
  const missing =
    monero.valid !== true
      ? "monero"
      : refundToAddress && refund.valid !== true
        ? "refund"
        : null;
  const validating = monero.pending || (refundToAddress && refund.pending);
  const [asked, setAsked] = useState<{
    field: "monero" | "refund";
    text: string;
  } | null>(null);
  const moneroInput = useRef<HTMLTextAreaElement>(null);
  const refundInput = useRef<HTMLTextAreaElement>(null);
  const continueButton = useRef<HTMLButtonElement>(null);
  const [wasMissing, setWasMissing] = useState(missing !== null);
  if (wasMissing !== (missing !== null)) setWasMissing(missing !== null);
  useEffect(() => {
    if (
      !wasMissing &&
      (moneroInput.current?.matches(":focus") ||
        refundInput.current?.matches(":focus"))
    ) {
      continueButton.current?.focus();
    }
  }, [wasMissing]);
  const chooseRefund = (destination: string) => {
    const toAddress = destination === "address";
    setRefundToAddress(toAddress);
    setRefundChosen(toAddress);
    if (!toAddress) dispatch(setBitcoinRefundAddress(""));
  };
  const close = () => {
    request.close().catch((error: unknown) => {
      console.error("Could not close the swap", error);
    });
  };
  const confirm = () => {
    if (checking || validating) return;
    if (missing === null) {
      request.confirm().catch((error: unknown) => {
        enqueueSnackbar(
          `Could not continue: ${error instanceof Error ? error.message : String(error)}`,
          { variant: "error" },
        );
      });
      return;
    }
    const entered =
      (missing === "monero" ? moneroAddress : bitcoinRefundAddress).trim() !==
      "";
    const coin = missing === "monero" ? "Monero" : "Bitcoin";
    setAsked({
      field: missing,
      text: entered ? `Check the ${coin} address` : `Enter a ${coin} address`,
    });
    (missing === "monero" ? moneroInput : refundInput).current?.focus();
  };
  const notice = (field: "monero" | "refund") =>
    asked?.field === field && missing === field ? asked : null;
  const continueOnEnter = (event: React.KeyboardEvent) => {
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    confirm();
  };

  return (
    <SwapStepFrame
      testId="swap-addresses-pane"
      step={1}
      title="Where should the XMR go?"
      onClose={close}
      logsSwapId={null}
      footer={
        <>
          <Button
            variant="outlined"
            color="inherit"
            data-testid="swap-addresses-cancel"
            onClick={close}
          >
            Cancel
          </Button>
          <Button
            variant="contained"
            ref={continueButton}
            data-testid="swap-addresses-continue"
            disabled={checking || validating}
            startIcon={
              checking ? (
                <CircularProgress size={18} color="inherit" />
              ) : undefined
            }
            onClick={confirm}
          >
            {checking ? "Checking the wallet" : "Continue"}
          </Button>
        </>
      }
    >
      <WebsiteOrigin origin={request.origin} testId="swap-addresses-origin" />
      <SwapStepBox action notice={notice("monero")}>
        <Typography variant="body2" fontWeight={700} sx={SWAP_ADDRESS_LABEL_SX}>
          <MoneroIcon sx={{ fontSize: 20, color: "primary.main" }} />
          Monero receive address
        </Typography>
        <TextField
          fullWidth
          hiddenLabel
          multiline
          minRows={2}
          autoFocus
          size="small"
          placeholder="Monero address"
          sx={SWAP_ADDRESS_FIELD_SX}
          value={moneroAddress}
          disabled={checking}
          error={monero.valid === false}
          helperText={monero.error}
          inputRef={moneroInput}
          onKeyDown={continueOnEnter}
          onChange={(event) => {
            setAsked(null);
            dispatch(setMoneroAddress(event.target.value));
          }}
          slotProps={{
            input: {
              endAdornment: monero.valid === true && (
                <CheckCircleRounded
                  data-testid="swap-addresses-monero-valid"
                  aria-label="Valid address"
                  sx={{ fontSize: 18, color: "success.main", ml: 0.5 }}
                />
              ),
            },
            htmlInput: {
              "aria-label": "Monero address",
              "data-testid": "swap-addresses-monero",
            },
          }}
        />
      </SwapStepBox>
      <SwapStepBox notice={notice("refund")}>
        <Typography
          id="swap-addresses-refund-label"
          variant="body2"
          fontWeight={700}
          sx={SWAP_ADDRESS_LABEL_SX}
        >
          <BitcoinIcon sx={{ fontSize: 20, color: "#f7931a" }} />
          Bitcoin refund address
        </Typography>
        <RadioGroup
          aria-labelledby="swap-addresses-refund-label"
          name="swap-addresses-refund-to"
          value={refundToAddress ? "address" : "wallet"}
          onChange={(event) => chooseRefund(event.target.value)}
        >
          <FormControlLabel
            value="wallet"
            disabled={checking}
            data-testid="swap-addresses-refund-to-wallet"
            control={<Radio size="small" />}
            label="Extension wallet"
          />
          <FormControlLabel
            value="address"
            disabled={checking}
            data-testid="swap-addresses-refund-to-address"
            control={<Radio size="small" />}
            label="Enter another address"
          />
        </RadioGroup>
        {refundToAddress && (
          <TextField
            fullWidth
            hiddenLabel
            multiline
            size="small"
            placeholder="Bitcoin address"
            sx={SWAP_ADDRESS_FIELD_SX}
            value={bitcoinRefundAddress}
            disabled={checking}
            error={refund.valid === false}
            helperText={refund.error}
            autoFocus={refundChosen}
            inputRef={refundInput}
            onKeyDown={continueOnEnter}
            onChange={(event) => {
              setAsked(null);
              dispatch(setBitcoinRefundAddress(event.target.value));
            }}
            slotProps={{
              htmlInput: {
                "aria-label": "Bitcoin refund address",
                "data-testid": "swap-addresses-refund",
              },
            }}
          />
        )}
      </SwapStepBox>
    </SwapStepFrame>
  );
}

const SWAP_ADDRESS_LABEL_SX = {
  display: "flex",
  alignItems: "center",
  gap: 1,
} as const;

const SWAP_ADDRESS_FIELD_SX = {
  "& .MuiInputBase-root": { py: 1 },
  "&& .MuiInputBase-input": {
    py: 0,
    fontFamily: "monospace",
    fontSize: "0.8125rem",
    lineHeight: 1.45,
  },
} as const;

function WebsiteStartWait() {
  return (
    <SwapStepFrame
      step={3}
      title="Negotiating the final offer"
      logsSwapId={null}
      footer={
        <>
          <Button variant="outlined" color="inherit" disabled>
            Cancel
          </Button>
          <Button variant="contained" disabled>
            Start swap
          </Button>
        </>
      }
    >
      <SwapStepWait>
        <SwapSetupLabel phase="preparing" />
      </SwapStepWait>
    </SwapStepFrame>
  );
}

function OpenWebsiteDeposit({
  engine,
  request,
}: {
  engine: EngineState;
  request: WebsiteStart;
}) {
  const status = engine.bitcoin;
  const { lockSats } = request;
  const latest = useBrowserSelector(
    (state) =>
      state.browserTaker.bitcoinLockEstimates[
        BitcoinLockEstimatePurpose.Entered
      ],
  );
  const estimateStatus = useBrowserSelector(
    (state) =>
      state.browserTaker.bitcoinLockEstimateStatus[
        BitcoinLockEstimatePurpose.Entered
      ],
  );
  const swapRunning = useBrowserSelector((state) =>
    selectAnySwapDriverLive(state.browserSwaps),
  );
  useWalletAutoSync({ engine, depositOpen: true, swapRunning });

  const [estimate, setEstimate] = useState<BitcoinLockAmountEstimate | null>(
    null,
  );
  if (latest?.lock_sats === lockSats && latest !== estimate) {
    setEstimate(latest);
  }

  const walletKnown = status != null;
  const estimateMissing =
    latest?.lock_sats !== lockSats &&
    estimateStatus.type !== "pending" &&
    estimateStatus.type !== "failed";
  useEffect(() => {
    if (!walletKnown || !estimateMissing) return;
    requestBitcoinLockEstimate(BitcoinLockEstimatePurpose.Entered, {
      type: "Locked",
      content: { lock_sats: lockSats },
    });
  }, [estimateMissing, lockSats, walletKnown]);

  const close = () => {
    request.close().catch((error: unknown) => {
      console.error("Could not close the deposit", error);
    });
  };
  const back = () => {
    request.back().catch((error: unknown) => {
      console.error("Could not go back to the addresses", error);
    });
  };

  if (status == null || estimate === null) {
    return (
      <SwapStepFrame
        step={2}
        title="Send the deposit now"
        status="Waiting for deposit"
        onStep={back}
        onClose={close}
        logsSwapId={null}
        footer={
          <Button variant="outlined" color="inherit" onClick={back}>
            Back
          </Button>
        }
      >
        {estimateStatus.type === "failed" ? (
          <Alert severity="error" data-testid="swap-deposit-estimate-failed">
            Could not estimate the network fee: {estimateStatus.error}
          </Alert>
        ) : (
          <Waiting label="Estimating the network fee" />
        )}
      </SwapStepFrame>
    );
  }
  const canContinue = lockWithinWalletBudget(estimate, status);
  return (
    <SwapDepositPane
      engine={engine}
      origin={request.origin}
      onBack={back}
      onClose={close}
      deposit={{
        depositSats: canContinue
          ? 0
          : bitcoinDepositSats(estimate.entered_sats, status),
        balanceSats: status.confirmed_sats + status.pending_sats,
        pendingSats: status.pending_sats,
        lockSats: estimate.lock_sats,
        feeSats: estimate.fee_sats,
        address: status.address,
        canContinue,
      }}
    />
  );
}

function SwapDepositPane({
  engine,
  origin,
  onBack,
  onClose,
  deposit,
}: {
  engine: EngineState;
  origin: string;
  onBack: () => void;
  onClose: () => void;
  deposit: DepositView;
}) {
  const [addressHintOpen, setAddressHintOpen] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const syncing = walletIsSyncing(
    engine.wallet != null,
    engine.activeWalletOperation,
  );
  const { enqueueSnackbar } = useSnackbar();
  const [scanRequested, setScanRequested] = useState(false);
  const [scanHeld, setScanHeld] = useState(false);
  if (scanRequested && !scanHeld && !syncing) setScanRequested(false);
  const scan = async () => {
    setScanRequested(true);
    setScanHeld(true);
    const held = new Promise((resolve) => setTimeout(resolve, SCAN_MINIMUM_MS));
    try {
      if (!syncing) await engine.run({ cmd: "sync_wallet" });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes("wallet operation is already running")) {
        enqueueSnackbar(`Could not scan for the deposit: ${message}`, {
          variant: "error",
        });
      }
    }
    await held;
    setScanHeld(false);
  };

  return (
    <SwapStepFrame
      testId="swap-deposit-pane"
      step={2}
      title="Send the deposit now"
      status={scanRequested ? "Scanning" : "Waiting for deposit"}
      statusTone={scanRequested ? "live" : "neutral"}
      onStep={onBack}
      onClose={onClose}
      logsSwapId={null}
      footer={
        <>
          <Button
            variant="outlined"
            color="inherit"
            data-testid="swap-deposit-back"
            onClick={onBack}
          >
            Back
          </Button>
          <Button
            variant="contained"
            data-testid="swap-deposit-sent"
            disabled={scanRequested || deposit.canContinue}
            startIcon={
              scanRequested ? (
                <CircularProgress size={18} color="inherit" />
              ) : undefined
            }
            onClick={() => void scan()}
          >
            {scanRequested ? "Scanning for deposit" : "I sent the funds"}
          </Button>
        </>
      }
    >
      <WebsiteOrigin origin={origin} testId="swap-deposit-origin" />
      <SwapStepBox>
        <Box
          data-testid="swap-deposit-summary"
          sx={{ display: "flex", flexDirection: "column", gap: 0.5 }}
        >
          <DepositRow
            label="Current balance"
            testId="swap-deposit-balance"
            action={
              <IconButton
                size="small"
                aria-label="Scan for the deposit"
                data-testid="swap-deposit-sync"
                disabled={syncing || scanRequested}
                onClick={() => void scan()}
              >
                <SyncIcon fontSize="small" />
              </IconButton>
            }
          >
            <SatsAmount amount={deposit.balanceSats} />
          </DepositRow>
          <DepositRow label="Pending" testId="swap-deposit-pending">
            <SatsAmount amount={deposit.pendingSats} />
          </DepositRow>
          <DepositRow label="Swap" testId="swap-deposit-lock">
            <SatsAmount amount={deposit.lockSats + deposit.feeSats} />
          </DepositRow>
          <DepositRow
            label="Including network fee"
            testId="swap-deposit-fee"
            labelIndent
            color="text.secondary"
          >
            <SatsAmount amount={deposit.feeSats} />
          </DepositRow>
          <Box sx={{ mt: 0.5, pt: 1, borderTop: 1, borderColor: "divider" }}>
            <DepositRow
              label="Still missing"
              testId="swap-deposit-missing"
              strong
            >
              <ClickToCopy content={formatSatsForBtcInput(deposit.depositSats)}>
                <SatsAmount amount={deposit.depositSats} />
              </ClickToCopy>
            </DepositRow>
          </Box>
        </Box>
      </SwapStepBox>
      <SwapStepBox action>
        <Tooltip
          title={DEPOSIT_ADDRESS_HINT}
          open={addressHintOpen}
          onOpen={() => setAddressHintOpen(true)}
          onClose={() => setAddressHintOpen(false)}
          describeChild
        >
          <Button
            variant="text"
            color="inherit"
            onClick={() => setAddressHintOpen(true)}
            endIcon={<InfoOutlinedIcon sx={{ fontSize: 18 }} />}
            sx={{
              alignSelf: "flex-start",
              minWidth: 0,
              p: 0,
              fontSize: (theme) => theme.typography.body1.fontSize,
              fontWeight: 700,
              "&:hover": { bgcolor: "transparent" },
            }}
          >
            Deposit address
          </Button>
        </Tooltip>
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 1.25,
            minWidth: 0,
          }}
        >
          <ClickToCopy content={deposit.address}>
            <Typography
              variant="body2"
              data-testid="swap-deposit-address"
              sx={{
                minWidth: 0,
                fontFamily: "monospace",
                overflowWrap: "anywhere",
              }}
            >
              {deposit.address}
            </Typography>
          </ClickToCopy>
          <DepositCopyButton content={deposit.address} />
        </Box>
        <Box sx={{ my: 0.5, borderTop: 1, borderColor: "divider" }} />
        <Typography variant="body1" fontWeight={700}>
          Please deposit exactly
        </Typography>
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 1.25,
          }}
        >
          <Typography
            component="div"
            variant="h5"
            fontWeight={700}
            color="primary.main"
            data-testid="swap-deposit-amount"
            sx={{ letterSpacing: "-0.02em" }}
          >
            <ClickToCopy content={formatSatsForBtcInput(deposit.depositSats)}>
              <SatsAmount amount={deposit.depositSats} />
            </ClickToCopy>
          </Typography>
          <DepositCopyButton
            content={formatSatsForBtcInput(deposit.depositSats)}
          />
        </Box>
        <Button
          color="inherit"
          fullWidth
          startIcon={<QrCode2Icon />}
          onClick={() => setQrOpen(true)}
          data-testid="swap-deposit-qr-open"
          sx={{ bgcolor: "action.selected", textTransform: "none" }}
        >
          Show QR code
        </Button>
        <Dialog
          open={qrOpen}
          onClose={() => setQrOpen(false)}
          disableScrollLock
          maxWidth="xs"
          fullWidth
          aria-labelledby="swap-deposit-qr-title"
        >
          <DialogTitle id="swap-deposit-qr-title">Scan to deposit</DialogTitle>
          <DialogContent>
            <Box
              data-testid="swap-deposit-qr"
              sx={{ display: "flex", justifyContent: "center" }}
            >
              <QRCode
                value={bitcoinDepositUri(deposit.address, deposit.depositSats)}
                size={240}
                role="img"
                aria-label="Deposit QR code"
                style={{
                  boxSizing: "border-box",
                  width: "100%",
                  maxWidth: 240,
                  height: "auto",
                  backgroundColor: "white",
                  borderRadius: 8,
                  padding: 8,
                }}
                viewBox="0 0 240 240"
              />
            </Box>
          </DialogContent>
          <DialogActions>
            <Button variant="contained" onClick={() => setQrOpen(false)}>
              Done
            </Button>
          </DialogActions>
        </Dialog>
      </SwapStepBox>
    </SwapStepFrame>
  );
}

const SCAN_MINIMUM_MS = 1_500;
const DEPOSIT_ADDRESS_HINT =
  "This is an address of the internal Bitcoin wallet running inside this browser. Deposit Bitcoin here to fund a swap";
function DepositCopyButton({ content }: { content: string }) {
  return (
    <ClickToCopy content={content}>
      <Button
        size="small"
        color="inherit"
        startIcon={<ContentCopyIcon sx={{ fontSize: 16 }} />}
        sx={{ flex: "none", bgcolor: "action.selected", textTransform: "none" }}
      >
        Copy
      </Button>
    </ClickToCopy>
  );
}

function DepositRow({
  label,
  testId,
  color = "text.primary",
  labelIndent = false,
  strong = false,
  action,
  children,
}: {
  label: string;
  testId: string;
  color?: string;
  labelIndent?: boolean;
  strong?: boolean;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "baseline",
        justifyContent: "space-between",
        gap: 2,
      }}
    >
      <Typography
        variant="body2"
        color={strong ? "text.primary" : "text.secondary"}
        fontWeight={strong ? 500 : 400}
        sx={{ pl: labelIndent ? 2 : 0 }}
      >
        {label}
      </Typography>
      <Box
        sx={{
          minWidth: { xs: 0, sm: "12rem" },
          flexShrink: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "flex-end",
          gap: 0.5,
        }}
      >
        {action}
        <Typography
          component="div"
          variant="body1"
          fontWeight={strong ? 700 : 400}
          color={color}
          data-testid={testId}
          sx={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}
        >
          {children}
        </Typography>
      </Box>
    </Box>
  );
}

function SwapSetupOverlay({
  content,
  children,
}: {
  content: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Box sx={{ position: "relative", width: "100%" }}>
      <Box
        aria-hidden="true"
        inert
        sx={{ filter: "blur(2.5px)", opacity: 0.72, pointerEvents: "none" }}
      >
        {children}
      </Box>
      {content == null ? null : (
        <Box
          sx={{
            position: "absolute",
            inset: 0,
            zIndex: 1,
            display: "grid",
            placeItems: "center",
            p: { xs: 0.5, sm: 2 },
            pointerEvents: "none",
          }}
        >
          <Paper
            elevation={0}
            sx={{
              width: "100%",
              maxWidth: "28rem",
              minHeight: "9rem",
              p: { xs: 2, sm: 2.5 },
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              borderRadius: 4,
              boxShadow: "0 8px 40px rgba(0, 0, 0, 0.18)",
              pointerEvents: "auto",
            }}
          >
            {content}
          </Paper>
        </Box>
      )}
    </Box>
  );
}

function SwapSetupForm({ children }: { children: React.ReactNode }) {
  return (
    <Box
      sx={{
        display: "flex",
        flexDirection: "column",
        gap: 2.5,
        width: "100%",
        flex: 1,
      }}
    >
      {children}
    </Box>
  );
}

function AssetPanel({
  children,
  tutorialTarget,
}: {
  children: React.ReactNode;
  tutorialTarget?: SwapTutorialTarget;
}) {
  return (
    <Box
      {...(tutorialTarget == null ? {} : swapTutorialAnchor(tutorialTarget))}
      sx={{
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
        gap: 1,
        p: 2,
        borderRadius: 4,
        bgcolor: "action.hover",
      }}
    >
      {children}
    </Box>
  );
}

function AssetBadge({ asset }: { asset: "BTC" | "XMR" }) {
  const Icon = asset === "BTC" ? BitcoinIcon : MoneroIcon;

  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        gap: 0.75,
        flexShrink: 0,
        py: 0.75,
        pl: 0.75,
        pr: 1.5,
        borderRadius: 999,
        bgcolor: "background.default",
      }}
    >
      <Icon
        sx={{
          fontSize: 24,
          color: asset === "BTC" ? "#f7931a" : "primary.main",
        }}
      />
      <Typography fontWeight={700}>{asset}</Typography>
    </Box>
  );
}

function QuickAmountButtons({ live }: { live: LiveSwapSetupView | null }) {
  if (live?.walletStatus == null) {
    return null;
  }

  const walletStatus = live.walletStatus;
  const minimum =
    live.minEstimate?.lock_sats === live.quote.min_quantity
      ? live.minEstimate
      : null;
  const maximum = live.makerMaximum;
  const rounded = (
    estimate: BitcoinLockAmountEstimate | null,
    direction: "down" | "up",
  ) => {
    if (estimate == null) return null;
    const sats = roundPresetSats(
      estimate.entered_sats,
      direction,
      minimum?.entered_sats ?? estimate.entered_sats,
      maximum?.entered_sats ?? estimate.entered_sats,
    );
    return { sats, estimate: sats === estimate.entered_sats ? estimate : null };
  };
  const presets = [
    { testId: "swap-amount-min", ...rounded(minimum, "up") },
    ...live.fractionEstimates.map((button) => ({
      testId: button.testId,
      sats: button.expectedEntered,
      estimate:
        button.estimate?.entered_sats === button.expectedEntered
          ? button.estimate
          : null,
    })),
    { testId: "swap-amount-max", ...rounded(maximum, "down") },
  ];
  const walletMaximumSats =
    walletStatus.max_giveable_sats + walletStatus.max_giveable_fee_sats;
  const seen = new Set<number>();

  return (
    <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75 }}>
      {presets.map(({ testId, sats, estimate }) => {
        const isFraction =
          testId !== "swap-amount-min" && testId !== "swap-amount-max";
        if (
          sats == null ||
          (estimate == null && isFraction) ||
          (estimate != null &&
            !amountEstimateIsValid(estimate, live.quote, walletStatus)) ||
          seen.has(sats)
        ) {
          return null;
        }
        seen.add(sats);
        const affordable =
          estimate != null
            ? lockWithinWalletBudget(estimate, walletStatus)
            : sats <= walletMaximumSats;
        const selected = live.amountEstimate?.entered_sats === sats;

        return (
          <Button
            key={testId}
            size="tiny"
            variant={selected ? "contained" : "secondary"}
            aria-pressed={selected}
            data-testid={testId}
            onClick={() =>
              estimate != null
                ? live.selectQuickAmount(estimate)
                : live.setBitcoinAmount(formatSatsForBtcInput(sats))
            }
            sx={{
              minWidth: 0,
              minHeight: 30,
              borderRadius: 999,
              px: 1.25,
              py: 0.25,
              fontSize: "0.75rem",
              whiteSpace: "nowrap",
              ...(!selected && {
                bgcolor: "background.default",
                color: affordable ? "text.primary" : "text.secondary",
              }),
              opacity: affordable ? 1 : 0.6,
            }}
          >
            {formatSatsForBtcInput(sats)} BTC
          </Button>
        );
      })}
    </Box>
  );
}

function SwapStartPane({
  view,
  engine,
}: {
  engine: EngineState;
  view: Extract<MakerOfferView, { type: "starting" | "approving" }>;
}) {
  const { flow } = view;
  const state = useBrowserSelector(
    (root) => root.browserSwaps.progress[flow.swap_id] ?? null,
  );
  const driver = useBrowserSelector(
    (root) => root.browserSwaps.drivers[flow.swap_id] ?? null,
  );
  const approval = useBrowserSelector((root) =>
    selectPendingLockBitcoinApproval(root, flow.swap_id),
  );
  const step = flow.request.step;
  if (driver?.terminal == null) {
    return approval != null ? (
      <LockBitcoinApprovalPane
        approval={approval}
        context={step.type === "Approve" ? step.content.context : undefined}
      />
    ) : (
      <SwapOfferWait flow={flow} state={state} driver={driver} />
    );
  }
  let content = (
    <SwapPane state={state} flow={flow} driver={driver} approval={approval} />
  );

  if (
    view.type === "approving" &&
    step.type === "Approve" &&
    step.content.answer === true
  ) {
    content = <Waiting label={<SwapSetupLabel phase="accepted" />} />;
  }

  return (
    <SwapCardFrame
      swapId={flow.swap_id}
      maxWidth={SWAP_FLOW_MAX_WIDTH}
      frameless={PROMPT_WINDOW}
      headerStatus={<SwapHeaderChip>Initiating</SwapHeaderChip>}
      headerAction={
        <>
          <SwapLogsDialog swapId={flow.swap_id} />
          <SwapPlaybackButton
            engine={engine}
            swapId={flow.swap_id}
            driver={driver}
            canResume={false}
            setup
          />
        </>
      }
    >
      <SwapContentBox minHeight={view.type === "approving" ? "auto" : "14rem"}>
        <Box
          data-testid={`swap-start-${flow.swap_id}`}
          sx={
            view.type === "approving"
              ? undefined
              : {
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  textAlign: "center",
                }
          }
        >
          <DriverTerminalNotice driver={driver} />
          {content}
        </Box>
      </SwapContentBox>
    </SwapCardFrame>
  );
}

function SwapCards({
  engine,
  ref,
}: {
  engine: EngineState;
  ref: React.Ref<HTMLDivElement>;
}) {
  const swaps = useBrowserSelector((state) => state.browserSwaps);
  const swapIds = useMemo(() => selectSwapCardIds(swaps), [swaps]);

  if (swapIds.length === 0) {
    return null;
  }

  return (
    <Box
      ref={ref}
      tabIndex={-1}
      data-testid="swap-cards"
      sx={{ display: "flex", flexDirection: "column", gap: 4, outline: "none" }}
    >
      {swapIds.map((swapId) => (
        <BrowserSwapCard key={swapId} engine={engine} swapId={swapId} />
      ))}
    </Box>
  );
}

function selectStartFlow(
  startFlows: Record<string, BrowserStartFlow>,
  swapId: string,
): BrowserStartFlow | null {
  for (const flow of Object.values(startFlows)) {
    if (flow.swap_id === swapId) {
      return flow;
    }
  }
  return null;
}

function BrowserSwapCard({
  engine,
  swapId,
}: {
  engine: EngineState;
  swapId: string;
}) {
  const dispatch = useAppDispatch();
  const state = useBrowserSelector(
    (root) => root.browserSwaps.progress[swapId] ?? null,
  );
  const driver = useBrowserSelector(
    (root) => root.browserSwaps.drivers[swapId] ?? null,
  );
  const startFlow = useBrowserSelector((root) =>
    selectStartFlow(root.browserSwaps.startFlows, swapId),
  );
  const amounts = useBrowserSelector((root) =>
    selectSwapAmounts(
      root.browserTaker.resumableSwaps,
      root.browserSwaps.approvedAmounts,
      swapId,
    ),
  );
  const approvedDetails = useBrowserSelector(
    (root) => root.browserSwaps.approvedDetails[swapId] ?? null,
  );
  const durableDetails = useBrowserSelector((root) => {
    const entry = root.browserTaker.resumableSwaps.find(
      (candidate) =>
        candidate.type === "Ready" && candidate.content.swap_id === swapId,
    );
    return entry?.type === "Ready" ? entry.content : null;
  });
  const stored = useBrowserSelector(
    (root) =>
      root.browserTaker.walletTransactions.find(
        (transaction) => transaction.swap?.swap_id === swapId,
      )?.swap ?? null,
  );
  const { maker } = useBrowserSelector(selectEndpoints);
  const [collapsed, setCollapsed] = useState(true);
  const canResume = useBrowserSelector((root) =>
    root.browserTaker.resumableSwaps.some(
      (entry) => entry.type === "Ready" && entry.content.swap_id === swapId,
    ),
  );
  const retryDeadline = activeRetryDeadline(state, driver);
  const setupBtcAmount =
    state?.curr.type === "SwapSetupInflight"
      ? state.curr.content.btc_lock_amount
      : null;
  const cardAction = selectSwapCardAction(driver);
  const completed =
    cardAction.type === "dismiss" && cardAction.label === "Done";
  const withheld =
    state?.curr.type === "BtcWithholdPublished" ||
    state?.curr.type === "BtcWithheld";
  const result = completed ? swapResult(state) : null;
  const success =
    result === "complete" &&
    state?.curr.type === "XmrRedeemed" &&
    amounts != null
      ? {
          amounts,
          redeemTxid: state.curr.content.xmr_redeem_txids.at(0) ?? null,
        }
      : null;
  const orphaned =
    state == null && startFlow == null && cardAction.type === "none";

  return (
    <>
      <SwapCardFrame
        swapId={swapId}
        maxWidth={SWAP_CARD_MAX_WIDTH}
        collapsed={collapsed}
        onCollapsedChange={setCollapsed}
        identityAction={
          <SwapDetailsDialog
            swapId={swapId}
            details={{
              makerAddress: maker.trim() || null,
              btcAmount:
                approvedDetails?.btc_lock_amount ??
                amounts?.btc_amount ??
                setupBtcAmount,
              xmrAmount:
                approvedDetails?.xmr_receive_amount ??
                amounts?.xmr_amount ??
                null,
              btcLockFee:
                approvedDetails?.btc_network_fee ??
                durableDetails?.btc_lock_fee ??
                null,
              cancelTimelock:
                approvedDetails?.cancel_timelock ??
                durableDetails?.cancel_timelock ??
                null,
              punishTimelock:
                approvedDetails?.punish_timelock ??
                durableDetails?.punish_timelock ??
                null,
              ...runningSwapPrivateDetails(approvedDetails, stored),
            }}
          />
        }
        headerStatus={
          result != null ? <SwapResultChip result={result} /> : undefined
        }
        headerAction={
          <>
            <SwapLogsDialog swapId={swapId} />
            <SwapPlaybackButton
              engine={engine}
              swapId={swapId}
              driver={driver}
              canResume={canResume}
            />
          </>
        }
      >
        <SwapContentBox
          minHeight={collapsed ? "auto" : undefined}
          footer={
            <>
              <SwapCardStepper state={state} driver={driver} />
              {cardAction.type === "dismiss" && (
                <Box sx={{ display: "flex", justifyContent: "flex-end" }}>
                  <SwapTerminalActionButton
                    swapId={swapId}
                    driver={driver}
                    variant={withheld ? "outlined" : "contained"}
                  />
                </Box>
              )}
            </>
          }
        >
          {(success == null || collapsed) && (
            <SwapAmountsToolbar
              swapId={swapId}
              amounts={amounts}
              refunded={result === "refunded"}
              etaMinutes={estimateSwapEtaMinutes(state?.curr ?? null)}
            />
          )}
          <Box sx={{ flex: 1 }}>
            {retryDeadline != null && (
              <Box sx={{ mb: collapsed ? 2 : 0 }}>
                <RetryBackoffAlert
                  deadlineMs={retryDeadline}
                  onResume={() => resumeSwap(swapId)}
                />
              </Box>
            )}
            <DriverTerminalNotice driver={driver} />
            <Box
              data-testid={`swap-pane-${swapId}`}
              hidden={collapsed && !orphaned}
            >
              {success != null ? (
                <SwapCompletePane
                  swapId={swapId}
                  amounts={success.amounts}
                  stored={stored}
                  redeemTxid={success.redeemTxid}
                />
              ) : (
                <SwapPane
                  state={state}
                  flow={startFlow}
                  driver={driver}
                  approval={null}
                />
              )}
            </Box>
          </Box>
        </SwapContentBox>
      </SwapCardFrame>
    </>
  );
}

type SwapResult = "complete" | "refunded" | "ended";

function swapResult(state: SwapState | null): SwapResult {
  if (state == null) {
    return "ended";
  }
  switch (effectiveSwapProgressEvent(state).type) {
    case "XmrRedeemed":
      return "complete";
    case "BtcRefunded":
    case "BtcEarlyRefunded":
    case "BtcAmnestyReceived":
    case "BtcMercyConfirmed":
      return "refunded";
    default:
      return "ended";
  }
}

const SWAP_RESULT_LABEL: Record<SwapResult, string> = {
  complete: "Completed",
  refunded: "Refunded",
  ended: "Ended",
};

function SwapResultChip({ result }: { result: SwapResult }) {
  return (
    <SwapHeaderChip positive={result === "complete"} testId="swap-result-chip">
      {SWAP_RESULT_LABEL[result]}
    </SwapHeaderChip>
  );
}

function SwapHeaderChip({
  positive = false,
  testId,
  children,
}: {
  positive?: boolean;
  testId?: string;
  children: React.ReactNode;
}) {
  return (
    <Typography
      variant="body2"
      fontWeight={700}
      data-testid={testId}
      sx={{
        px: 1.25,
        py: 0.25,
        borderRadius: 999,
        whiteSpace: "nowrap",
        color: positive ? "success.main" : "text.secondary",
        bgcolor: (theme) =>
          positive
            ? `${theme.palette.success.main}1f`
            : theme.palette.action.selected,
      }}
    >
      {children}
    </Typography>
  );
}

function DriverTerminalNotice({
  driver,
}: {
  driver: BrowserSwapDriver | null;
}) {
  if (driver?.terminal?.type === "Failed") {
    return (
      <Alert severity="error" sx={{ marginBottom: 2 }}>
        <AlertTitle>The swap driver stopped</AlertTitle>
        {driver.terminal.content.error}
      </Alert>
    );
  }

  if (driver?.terminal?.type === "Cancelled") {
    return (
      <Alert severity="info" sx={{ marginBottom: 2 }}>
        The driver was stopped.
      </Alert>
    );
  }

  return null;
}

function SwapPlaybackButton({
  engine,
  swapId,
  driver,
  canResume,
  setup = false,
}: {
  engine: EngineState;
  swapId: string;
  driver: BrowserSwapDriver | null;
  canResume: boolean;
  setup?: boolean;
}) {
  const { enqueueSnackbar } = useSnackbar();
  const [suspendOpen, setSuspendOpen] = useState(false);
  const [disableAutoResume, setDisableAutoResume] = useState(false);
  const [suspendError, setSuspendError] = useState<string | null>(null);
  const [playPending, setPlayPending] = useState(false);
  const action = selectSwapPlaybackAction(driver, canResume);

  async function play() {
    setPlayPending(true);
    try {
      await resumeSwap(swapId);
    } catch (error: unknown) {
      enqueueSnackbar(
        `Could not resume swap: ${error instanceof Error ? error.message : String(error)}`,
        { variant: "error" },
      );
    } finally {
      setPlayPending(false);
    }
  }

  async function suspend() {
    setSuspendError(null);
    try {
      await cancelSwap(swapId, disableAutoResume);
    } catch (error: unknown) {
      setSuspendError(error instanceof Error ? error.message : String(error));
      throw error;
    }
  }

  if (action.type === "none") {
    return null;
  }

  const pending = playPending || (action.type === "suspend" && action.stopping);
  const label = action.type === "play" ? "Resume swap" : "Suspend swap";

  if (setup) {
    return (
      <Tooltip title="Cancel swap">
        <span>
          <IconButton
            size="small"
            color="warning"
            disabled={pending || engine.lifecycle.phase === "dead"}
            aria-label="Cancel swap"
            data-testid={`swap-cancel-${swapId}`}
            onClick={() =>
              void cancelSwap(swapId, true).catch((error: unknown) =>
                enqueueSnackbar(
                  `Could not cancel the swap: ${error instanceof Error ? error.message : String(error)}`,
                  { variant: "error" },
                ),
              )
            }
          >
            {pending ? (
              <CircularProgress size={18} color="inherit" />
            ) : (
              <StopSwapIcon />
            )}
          </IconButton>
        </span>
      </Tooltip>
    );
  }

  return (
    <>
      <Tooltip title={label}>
        <span>
          <IconButton
            size="small"
            color={action.type === "suspend" ? "warning" : "primary"}
            disabled={pending || engine.lifecycle.phase === "dead"}
            aria-label={label}
            data-testid={`swap-${action.type}-${swapId}`}
            onClick={() =>
              action.type === "play" ? void play() : setSuspendOpen(true)
            }
          >
            {pending ? (
              <CircularProgress size={18} color="inherit" />
            ) : action.type === "play" ? (
              <PlaySwapIcon />
            ) : (
              <StopSwapIcon />
            )}
          </IconButton>
        </span>
      </Tooltip>
      <Dialog open={suspendOpen} onClose={() => setSuspendOpen(false)}>
        <DialogTitle>Suspend running swap?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            This stops the driver without aborting or refunding the swap. Its
            durable state remains available to resume.
          </DialogContentText>
          <FormControlLabel
            control={
              <Checkbox
                checked={disableAutoResume}
                onChange={(event) => setDisableAutoResume(event.target.checked)}
              />
            }
            label="Don't auto resume on startup"
          />
          {suspendError != null && (
            <Alert
              severity="error"
              data-testid={`swap-suspend-error-${swapId}`}
            >
              {suspendError}
            </Alert>
          )}
        </DialogContent>
        <DialogActions>
          <Button variant="outlined" onClick={() => setSuspendOpen(false)}>
            Keep running
          </Button>
          <PromiseInvokeButton
            variant="contained"
            contextRequirement={false}
            displayErrorSnackbar={false}
            onInvoke={suspend}
            onSuccess={() => setSuspendOpen(false)}
            data-testid={`swap-suspend-confirm-${swapId}`}
          >
            Suspend
          </PromiseInvokeButton>
        </DialogActions>
      </Dialog>
    </>
  );
}

function SwapTerminalActionButton({
  swapId,
  driver,
  variant = "contained",
}: {
  swapId: string;
  driver: BrowserSwapDriver | null;
  variant?: "contained" | "outlined";
}) {
  const dispatch = useAppDispatch();
  const action = selectSwapCardAction(driver);
  if (action.type !== "dismiss") {
    return null;
  }

  return (
    <Button
      variant={variant}
      onClick={() => dispatch(swapTerminalCardDismissed(swapId))}
      data-testid={`swap-dismiss-${swapId}`}
      sx={{
        minHeight: 48,
        minWidth: { sm: 160 },
        width: { xs: "100%", sm: "auto" },
      }}
    >
      {action.label}
    </Button>
  );
}

function StopSwapIcon() {
  return (
    <SvgIcon fontSize="small">
      <path d="M6 6h12v12H6V6Z" />
    </SvgIcon>
  );
}

function PlaySwapIcon() {
  return (
    <SvgIcon fontSize="small">
      <path d="M8 5v14l11-7L8 5Z" />
    </SvgIcon>
  );
}

function ResumableSwaps({ engine }: { engine: EngineState }) {
  const entries = useBrowserSelector(selectVisibleResumableSwaps);
  const driversStatus = useBrowserSelector(
    (state) => state.browserSwaps.driversStatus,
  );
  const resumableStatus = useBrowserSelector(
    (state) => state.browserTaker.resumableSwapsStatus,
  );
  const { moneroNode } = useBrowserSelector(selectEndpoints);
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  if (engine.wallet == null) {
    return null;
  }

  if (resumableStatus.type === "failed") {
    return (
      <EngineQueryFailureAlert
        status={resumableStatus}
        title="Could not read resumable swaps"
        onRetry={refreshResumableSwaps}
        engineDied={engine.lifecycle.phase === "dead"}
      />
    );
  }

  if (resumableStatus.type === "pending") {
    return <Waiting label="Reading resumable swaps" />;
  }

  if (resumableStatus.type === "idle") {
    return <Empty>resumable swaps have not been read</Empty>;
  }

  if (driversStatus.type === "pending") {
    return <Waiting label="Reading active swap drivers" />;
  }

  if (driversStatus.type === "idle") {
    return <Empty>active swap drivers have not been read</Empty>;
  }

  if (driversStatus.type === "failed") {
    return null;
  }

  return (
    <ResumableSwapRows
      entries={entries}
      now={now}
      renderResume={(swap) => (
        <EngineButton
          engine={engine}
          testId={`swap-resume-${swap.swap_id}`}
          command={() => ({
            cmd: "resume_swap",
            args: {
              swap_id: swap.swap_id,
              monero_nodes: endpointUrls(moneroNode),
            },
          })}
        >
          Resume
        </EngineButton>
      )}
    />
  );
}

function PastSwaps({ engine }: { engine: EngineState }) {
  const swaps = useBrowserSelector((state) => state.browserTaker.pastSwaps);
  const status = useBrowserSelector(
    (state) => state.browserTaker.pastSwapsStatus,
  );
  const syncing = useBrowserSelector((state) => {
    const summary = state.browserTaker.syncSummary;
    return (
      summary?.type === "Configured" &&
      summary.content.rows.some((row) => row.local.type === "Downloading")
    );
  });

  if (engine.wallet == null) {
    return null;
  }

  return (
    <PastSwapHistory
      swaps={swaps}
      status={status}
      onRetry={loadOlderPastSwaps}
      engineDied={engine.lifecycle.phase === "dead"}
      syncing={syncing}
    />
  );
}

function WalletActivityPane({ engine }: { engine: EngineState }) {
  const transactions = useBrowserSelector(
    (state) => state.browserTaker.walletTransactions,
  );
  const status = useBrowserSelector(
    (state) => state.browserTaker.walletTransactionsStatus,
  );

  if (engine.wallet == null) {
    return null;
  }

  return (
    <WalletActivity
      transactions={transactions}
      status={status}
      onRetry={refreshWalletTransactions}
      engineDied={engine.lifecycle.phase === "dead"}
    />
  );
}

function SwapDriverRegistryFailure() {
  const status = useBrowserSelector(
    (state) => state.browserSwaps.driversStatus,
  );
  const engineDied = useBrowserSelector(
    (state) => state.browserTaker.lifecycle.phase === "dead",
  );

  return (
    <EngineQueryFailureAlert
      status={status}
      title="Could not read active swap drivers"
      onRetry={requestSwapDrivers}
      engineDied={engineDied}
    />
  );
}

function AutoResumeFailure() {
  const status = useBrowserSelector(
    (state) => state.browserSwaps.autoResumeStatus,
  );
  const engineDied = useBrowserSelector(
    (state) => state.browserTaker.lifecycle.phase === "dead",
  );

  return (
    <EngineQueryFailureAlert
      status={status}
      title="Could not auto-resume swaps"
      onRetry={requestAutoResume}
      engineDied={engineDied}
    />
  );
}

function WalletSetupFailurePane() {
  const error = useBrowserSelector(
    (state) => state.browserTaker.walletSetupError,
  );

  if (error == null) {
    return null;
  }

  return (
    <Alert severity="error" data-testid="wallet-setup-error">
      <AlertTitle>Wallet setup failed</AlertTitle>
      <ExpandableErrorDetails error={error} />
    </Alert>
  );
}

function SwapPane({
  state,
  flow,
  driver,
  approval,
}: {
  state: SwapState | null;
  flow: BrowserStartFlow | null;
  driver: BrowserSwapDriver | null;
  approval: PendingLockBitcoinApprovalRequest | null;
}) {
  if (
    driver?.terminal?.type === "Failed" ||
    driver?.terminal?.type === "Cancelled"
  ) {
    return state == null ? (
      <Empty>no swap progress was reported before the driver stopped</Empty>
    ) : (
      <Typography variant="body2" color="text.secondary">
        Last recorded swap state: {state.curr.type}
      </Typography>
    );
  }

  if (approval != null) {
    const step = flow?.request.step;
    return (
      <LockBitcoinApprovalPane
        approval={approval}
        context={step?.type === "Approve" ? step.content.context : undefined}
      />
    );
  }

  if (state != null) {
    return <SwapStatePage state={state} lockBitcoinApprovalMode="waiting" />;
  }

  if (driver?.terminal?.type === "Completed") {
    return (
      <Empty>no swap progress was reported before the driver stopped</Empty>
    );
  }

  if (flow != null || driver?.phase != null) {
    return (
      <Waiting
        label={
          <SwapSetupLabel phase={swapSetupPhase(flow?.request.step, state)} />
        }
      />
    );
  }

  return (
    <Alert severity="error">
      The swap exists, but neither its progress nor a live driver is available.
    </Alert>
  );
}

function SwapOfferWait({
  flow,
  state,
  driver,
}: {
  flow: BrowserStartFlow;
  state: SwapState | null;
  driver: BrowserSwapDriver | null;
}) {
  const { enqueueSnackbar } = useSnackbar();
  const { step } = flow.request;
  const accepted = step.type === "Approve" && step.content.answer === true;
  const stopping = driver?.phase === SwapDriverPhase.Stopping;
  const lockSats =
    state?.curr.type === "SwapSetupInflight"
      ? state.curr.content.btc_lock_amount
      : null;
  const cancel = () => {
    cancelSwap(flow.swap_id, true).catch((error: unknown) => {
      enqueueSnackbar(
        `Could not cancel the swap: ${error instanceof Error ? error.message : String(error)}`,
        { variant: "error" },
      );
    });
  };

  return (
    <SwapStepFrame
      testId={`swap-start-${flow.swap_id}`}
      step={3}
      title={accepted ? "Starting the swap" : "Negotiating the final offer"}
      onClose={accepted || stopping ? undefined : cancel}
      logsSwapId={flow.swap_id}
      footer={
        <>
          <Button
            variant="outlined"
            color="inherit"
            aria-label="Cancel swap"
            data-testid={`swap-cancel-${flow.swap_id}`}
            disabled={accepted || stopping}
            startIcon={
              stopping ? (
                <CircularProgress size={18} color="inherit" />
              ) : undefined
            }
            onClick={cancel}
          >
            Cancel
          </Button>
          <Button variant="contained" disabled>
            Start swap
          </Button>
        </>
      }
    >
      <SwapStepWait>
        <SwapSetupLabel
          phase={swapSetupPhase(step, state)}
          amount={lockSats != null && <SatsAmount amount={lockSats} />}
        />
      </SwapStepWait>
    </SwapStepFrame>
  );
}

function SwapStepWait({ children }: { children: ReactNode }) {
  return (
    <Box
      sx={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 2,
        pb: 8,
        textAlign: "center",
      }}
    >
      <CircularProgress size={28} color="inherit" />
      <Typography
        component="div"
        fontWeight={500}
        data-testid="swap-offer-wait"
        sx={{ fontSize: "1.125rem", textWrap: "balance" }}
      >
        {children}
      </Typography>
    </Box>
  );
}

function LockBitcoinApprovalPane({
  approval,
  context,
}: {
  approval: PendingLockBitcoinApprovalRequest;
  context: SwapStartContext | undefined;
}) {
  if (usesExtension) {
    return (
      <>
        <SwapStepFrame
          testId="lock-bitcoin-wait"
          step={3}
          title="Swap offer"
          logsSwapId={approval.request.content.swap_id}
        >
          <SwapStepWait>Answer the offer in the extension</SwapStepWait>
        </SwapStepFrame>
        <Dialog
          open
          disableEscapeKeyDown
          maxWidth={false}
          fullWidth
          aria-label="Swap offer"
          data-testid="lock-bitcoin-popup"
          slotProps={{ paper: { sx: swapFlowDialogPaperSx } }}
        >
          <LockBitcoinApprovalReceipt
            request={approval}
            context={context}
            embedded
          />
        </Dialog>
      </>
    );
  }
  return (
    <Box
      data-testid="lock-bitcoin-approval"
      sx={{ width: "100%", height: PROMPT_WINDOW ? "100%" : undefined }}
    >
      <LockBitcoinApprovalReceipt request={approval} context={context} />
    </Box>
  );
}

function SwapSetupErrors({
  startError = null,
  onStartErrorClosed,
  onShowSetup,
}: {
  startError?: SwapSetupErrorKind | null;
  onStartErrorClosed?: () => void;
  onShowSetup?: () => void;
}) {
  const dispatch = useAppDispatch();
  const swaps = useBrowserSelector((state) => state.browserSwaps);
  const swapError = useMemo(() => selectFirstSwapSetupError(swaps), [swaps]);
  const shown =
    startError !== null
      ? {
          key: "start",
          error: { kind: startError, details: null },
          close: () => onStartErrorClosed?.(),
        }
      : swapError !== null
        ? {
            key: swapError.swapId,
            error: usesExtension
              ? { ...swapError.error, details: null }
              : swapError.error,
            close: () => dispatch(swapTerminalCardDismissed(swapError.swapId)),
          }
        : null;
  if (shown === null) return null;

  return (
    <SwapSetupFailureDialog
      key={shown.key}
      error={shown.error}
      onDone={shown.close}
      onAction={
        usesExtension
          ? (action) => {
              if (action === "open-extension") return openExtensionWallet();
              onShowSetup?.();
              focusSwapTutorialTarget(action);
            }
          : undefined
      }
    />
  );
}

function focusSwapTutorialTarget(target: SwapTutorialTarget) {
  window.requestAnimationFrame(() => {
    const anchor = document.querySelector<HTMLElement>(
      swapTutorialAnchorSelector(target),
    );
    const control =
      anchor?.matches("input, button") === true
        ? anchor
        : anchor?.querySelector<HTMLElement>("input, button");
    control?.focus();
  });
}

export function WebsiteStartSync({ engine }: { engine: EngineState }) {
  const held = useBrowserSelector(
    (state) => state.browserSwaps.websiteStart.held,
  );
  return held ? <HeldStartSync engine={engine} /> : null;
}

function HeldStartSync({ engine }: { engine: EngineState }) {
  const swapRunning = useBrowserSelector((state) =>
    selectAnySwapDriverLive(state.browserSwaps),
  );
  useWalletAutoSync({ engine, depositOpen: true, swapRunning });
  return null;
}

function ExtensionOpenFailureNotice() {
  const { enqueueSnackbar } = useSnackbar();
  useEffect(
    () =>
      subscribeExtensionOpenFailure(() =>
        enqueueSnackbar(
          "Could not open the extension. Open it from the browser toolbar.",
          { variant: "error" },
        ),
      ),
    [enqueueSnackbar],
  );
  return null;
}

function ExtensionReviewPopup() {
  const pending = useSyncExternalStore(
    subscribeExtensionReviews,
    extensionReviewsSnapshot,
    extensionReviewsSnapshot,
  );
  return (
    <Dialog
      open={pending > 0}
      disableEscapeKeyDown
      maxWidth="xs"
      fullWidth
      aria-labelledby="extension-review-title"
      data-testid="extension-review-popup"
    >
      <DialogTitle id="extension-review-title">
        Answer in the extension
      </DialogTitle>
      <DialogContent>
        <Typography>
          This request is waiting for your answer in the extension.
        </Typography>
      </DialogContent>
      <DialogActions>
        <Button variant="contained" onClick={openExtensionWallet}>
          Open extension
        </Button>
      </DialogActions>
    </Dialog>
  );
}

const ENGINE_STOPPED_TITLE = "The engine stopped";
const ENGINE_STOPPED_SWAPS =
  "Swaps are not being executed and will not complete until the wallet engine runs again.";

function EngineDeathReason({ reason }: { reason: string }) {
  return (
    <Box
      component="pre"
      sx={{
        margin: 0,
        whiteSpace: "pre-wrap",
        overflowWrap: "anywhere",
        fontFamily: "monospace",
        fontSize: "0.8rem",
      }}
    >
      {reason}
    </Box>
  );
}

function EngineDeathPane({ engine }: { engine: EngineState }) {
  const [ignored, setIgnored] = useState(false);
  const restart = useReloadEngine();
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const recover = () => {
    setRecoveryError(null);
    restartInRecovery().catch((failure: unknown) =>
      setRecoveryError(
        failure instanceof Error ? failure.message : String(failure),
      ),
    );
  };

  if (engine.lifecycle.phase !== "dead") {
    return null;
  }
  const { death } = engine.lifecycle;

  return (
    <>
      <Dialog
        open={!ignored}
        aria-labelledby="engine-died-title"
        data-testid="engine-died-dialog"
      >
        <DialogTitle id="engine-died-title">{ENGINE_STOPPED_TITLE}</DialogTitle>
        <DialogContent>
          <CrashStorageWarning />
          <DialogContentText
            component="pre"
            sx={{
              whiteSpace: "pre-wrap",
              overflowWrap: "anywhere",
              fontFamily: "monospace",
              fontSize: "0.8rem",
            }}
          >
            {death.reason}
          </DialogContentText>
          {restart.error !== null && (
            <Alert severity="error" sx={{ mt: 2 }}>
              {restart.error}
            </Alert>
          )}
          {recoveryError !== null && (
            <Alert severity="error" sx={{ mt: 2 }}>
              {recoveryError}
            </Alert>
          )}
          <DialogContentText sx={{ mt: 2 }}>
            {ENGINE_STOPPED_SWAPS} Reload restarts the extension&apos;s wallet
            engine, which reopens this wallet and resumes its swaps. If it stops
            again while opening the wallet, start without opening it to read the
            diagnostics first.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button
            variant="outlined"
            onClick={() => setIgnored(true)}
            data-testid="engine-died-ignore"
          >
            Ignore
          </Button>
          {import.meta.env.VITE_FIREFOX_EXTENSION === true && (
            <Button
              variant="outlined"
              onClick={recover}
              data-testid="engine-died-recovery"
            >
              Start without opening the wallet
            </Button>
          )}
          <Button
            variant="contained"
            autoFocus
            onClick={restart.reload}
            data-testid="engine-died-reload"
          >
            Reload
          </Button>
        </DialogActions>
      </Dialog>
      <Alert
        severity="error"
        data-testid="engine-died"
        action={
          <Button color="inherit" size="small" onClick={restart.reload}>
            Reload
          </Button>
        }
      >
        <AlertTitle>{ENGINE_STOPPED_TITLE}</AlertTitle>
        <EngineDeathReason reason={death.reason} />
      </Alert>
    </>
  );
}

function Waiting({ label }: { label: ReactNode }) {
  return <CircularProgressWithSubtitle description={label} />;
}

function SwapRunStepper({ state }: { state: SwapState | null }) {
  const progress = swapSteps(state);
  const steps = progress?.steps ?? SWAP_RUN_STEPS;
  const active = progress?.active ?? null;
  const currentStep = active == null ? null : steps[active];

  return (
    <Box>
      <Box
        component="ol"
        aria-label="Swap progress"
        sx={{
          listStyle: "none",
          m: 0,
          p: 0,
          display: "grid",
          gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))`,
          columnGap: 0.75,
        }}
      >
        {steps.map((step, index) => {
          const current = index === active;
          const reached = active != null && index <= active;
          const color = step.loss ? "error.main" : "primary.main";
          const Coin = step.asset === "BTC" ? BitcoinIcon : MoneroIcon;

          return (
            <Box
              component="li"
              key={step.label}
              aria-current={current ? "step" : undefined}
              sx={{ display: "flex", flexDirection: "column", gap: 1 }}
            >
              <Box
                sx={{
                  height: 4,
                  borderRadius: 2,
                  bgcolor: reached ? color : "divider",
                  ...(current &&
                    !step.loss && {
                      opacity: 0.5,
                      "@media (prefers-reduced-motion: no-preference)": {
                        animation: "swap-leg-pulse 1.6s ease-in-out infinite",
                      },
                      "@keyframes swap-leg-pulse": {
                        "50%": { opacity: 1 },
                      },
                    }),
                }}
              />
              <Typography
                variant="caption"
                color={
                  !reached
                    ? "text.secondary"
                    : step.loss
                      ? "error.main"
                      : "text.primary"
                }
                fontWeight={current ? 700 : 400}
                sx={{ lineHeight: 1.3, display: { xs: "none", sm: "block" } }}
              >
                <Coin
                  sx={{
                    fontSize: 12,
                    mr: 0.5,
                    verticalAlign: "-1px",
                    color: reached ? color : "text.disabled",
                  }}
                />
                {step.label}
              </Typography>
            </Box>
          );
        })}
      </Box>
      <Typography
        variant="caption"
        color={currentStep?.loss ? "error.main" : "text.secondary"}
        sx={{ display: { xs: "block", sm: "none" }, mt: 1 }}
      >
        {active == null ? (
          " "
        ) : currentStep == null ? (
          "All steps done"
        ) : (
          <>
            Step {active + 1} of {steps.length} ·{" "}
            <Box component="strong" sx={{ color: "text.primary" }}>
              {currentStep.label}
            </Box>
          </>
        )}
      </Typography>
    </Box>
  );
}

function SwapCardStepper({
  state,
  driver,
}: {
  state: SwapState | null;
  driver: BrowserSwapDriver | null;
}) {
  if (driver?.terminal != null) {
    return null;
  }

  if (state != null || driver?.phase != null) {
    return <SwapRunStepper state={state} />;
  }

  return null;
}

function GetBitcoinButton({ engine }: { engine: EngineState }) {
  const [pending, setPending] = useState(false);
  const { enqueueSnackbar } = useSnackbar();

  const address = engine.wallet?.address;

  async function askFaucet(walletAddress: string) {
    setPending(true);

    try {
      const response = await fetch(FAUCET_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: walletAddress }),
      });
      const body = (await response.json()) as {
        txid?: string;
        error?: string;
      };

      if (body.txid != null) {
        enqueueSnackbar(`Faucet sent coins: ${body.txid}`, {
          variant: "success",
        });
      } else {
        enqueueSnackbar(`Faucet said no: ${body.error ?? response.status}`, {
          variant: "error",
        });
      }
    } catch (error: unknown) {
      enqueueSnackbar(`Faucet request failed: ${String(error)}`, {
        variant: "error",
      });
    } finally {
      setPending(false);
    }
  }

  return (
    <Button
      variant="text"
      disabled={pending || address == null}
      onClick={() => {
        if (address != null) {
          void askFaucet(address);
        }
      }}
      data-testid="get-bitcoin"
      startIcon={<AddIcon />}
      endIcon={pending ? <CircularProgress size={18} color="inherit" /> : null}
      sx={{
        borderRadius: 999,
        px: 2,
        bgcolor: "background.paper",
        border: 1,
        borderColor: "divider",
        color: "text.primary",
        fontWeight: 700,
        "&:hover": { bgcolor: "action.hover" },
      }}
    >
      Get test Bitcoin
    </Button>
  );
}

function WalletPane({
  engine,
  fullScan,
  fastSync,
  secrets,
}: {
  engine: EngineState;
  fullScan: React.ReactNode;
  fastSync: React.ReactNode;
  secrets: React.ReactNode;
}) {
  const secretsList = (
    <Box sx={{ gridArea: "secrets", minWidth: 0, alignSelf: "start" }}>
      <Box sx={{ display: { xs: "block", md: "none" }, mb: 1 }}>
        <SectionHeading>Backup and recovery</SectionHeading>
      </Box>
      <Box
        sx={{
          borderRadius: 4,
          border: 1,
          borderColor: "divider",
          overflow: "hidden",
          display: "flex",
          flexDirection: "column",
          "& > span": { display: "flex" },
          "& > * + *": { borderTop: 1, borderColor: "divider" },
        }}
      >
        {secrets}
        {!usesExtension && (
          <Button
            variant="text"
            href="#diagnostics"
            data-testid="wallet-diagnostics-open"
            startIcon={<DiagnosticsChip />}
            endIcon={<ChevronRightIcon />}
            sx={{
              ...SECRET_ROW_SX,
              borderTop: 1,
              borderColor: "divider",
            }}
          >
            <Typography component="span" fontWeight={700}>
              Diagnostics
            </Typography>
          </Button>
        )}
      </Box>
    </Box>
  );

  if (engine.wallet == null) {
    return (
      <>
        <Box sx={{ gridArea: "balance" }}>
          <Empty>no wallet yet</Empty>
        </Box>
        {secretsList}
      </>
    );
  }

  return (
    <>
      <Box sx={{ gridArea: "balance", minWidth: 0, display: "grid", gap: 2 }}>
        <WalletBalanceCard
          engine={engine}
          name={walletName(engine.wallet.fingerprint)}
          fullScan={fullScan}
          fastSync={fastSync}
        />
      </Box>
      <Box sx={{ gridArea: "receive", minWidth: 0 }}>
        <WalletAddressCard address={engine.wallet.address} />
      </Box>
      {secretsList}
    </>
  );
}

function WalletAddressCard({ address }: { address: string }) {
  return <ActionableMonospaceTextBox content={address} />;
}

function BitcoinBalance({
  engine,
  variant,
  spinnerAfter = false,
}: {
  engine: EngineState;
  variant: "inherit" | "h5";
  spinnerAfter?: boolean;
}) {
  const lastKnown = useBrowserSelector(
    (state) => state.browserTaker.lastKnownBalance,
  );
  const reloading =
    engine.bitcoin == null ||
    walletIsSyncing(engine.wallet != null, engine.activeWalletOperation);
  const sats =
    engine.bitcoin != null
      ? engine.bitcoin.confirmed_sats + engine.bitcoin.pending_sats
      : lastKnown != null && lastKnown.address === engine.wallet?.address
        ? lastKnown.sats
        : null;

  return (
    <Typography
      component="span"
      variant={variant}
      data-testid="bitcoin-balance"
      sx={{
        display: "inline-flex",
        alignItems: "center",
        gap: 1,
        color: reloading ? "text.disabled" : undefined,
      }}
    >
      {reloading && !spinnerAfter && (
        <CircularProgress size="0.8em" color="inherit" />
      )}
      {sats == null ? "—" : <SatsAmount amount={sats} />}
      {reloading && spinnerAfter && (
        <CircularProgress size="0.6em" color="inherit" />
      )}
    </Typography>
  );
}

function WalletBalanceCard({
  engine,
  name,
  fullScan,
  fastSync,
}: {
  engine: EngineState;
  name: string;
  fullScan: React.ReactNode;
  fastSync: React.ReactNode;
}) {
  const bitcoin = engine.bitcoin;
  const gutter = { xs: 2.5, sm: 3 };
  return (
    <Box
      sx={{
        height: "100%",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        borderRadius: 4,
        border: 1,
        borderColor: "divider",
        bgcolor: "background.paper",
      }}
    >
      <Box sx={{ flex: 1, p: gutter }}>
        <Box
          sx={{
            display: "flex",
            alignItems: "baseline",
            justifyContent: "space-between",
            gap: 2,
          }}
        >
          <Typography variant="body2" fontWeight={500} color="text.secondary">
            Bitcoin balance
          </Typography>
          <Typography
            variant="body2"
            color="text.secondary"
            data-testid="wallet-name"
          >
            {name}
          </Typography>
        </Box>
        <Typography
          component="div"
          sx={{
            mt: 1,
            fontSize: { xs: "2.25rem", sm: "2.75rem" },
            fontWeight: 700,
            letterSpacing: "-0.03em",
            lineHeight: 1.1,
            fontVariantNumeric: "tabular-nums",
            overflowWrap: "anywhere",
          }}
        >
          <BitcoinBalance engine={engine} variant="inherit" spinnerAfter />
        </Typography>
        {bitcoin != null && bitcoin.pending_sats > 0 && (
          <Box sx={{ mt: 1 }}>
            <BalanceStatus icon={<InfoOutlinedIcon fontSize="small" />}>
              <span data-testid="wallet-balance-unconfirmed">
                <SatsAmount amount={bitcoin.pending_sats} /> of it is
                unconfirmed
              </span>
            </BalanceStatus>
          </Box>
        )}
      </Box>
      <Box
        sx={{
          px: gutter,
          py: 1,
          borderTop: 1,
          borderColor: "divider",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          columnGap: 1,
        }}
      >
        {fastSync}
        {fullScan}
      </Box>
    </Box>
  );
}

function BalanceStatus({
  icon,
  children,
}: {
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        gap: 1,
        color: "text.secondary",
      }}
    >
      {icon}
      <Typography variant="body2" color="inherit">
        {children}
      </Typography>
    </Box>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <Typography variant="body2" color="text.secondary">
      {children}
    </Typography>
  );
}

function HeldStartButton() {
  return (
    <Button
      variant="contained"
      fullWidth
      data-testid="swap-open-approval"
      startIcon={<CircularProgress size={16} color="inherit" />}
      onClick={openExtensionWallet}
    >
      Finish in extension
    </Button>
  );
}

function ExtensionStartButton({ live }: { live: LiveSwapSetupView }) {
  if (live.startPending) return <HeldStartButton />;

  return (
    <Button
      variant="contained"
      fullWidth
      data-testid="swap-start"
      disabled={
        live.maker.trim() === "" ||
        live.moneroNode.trim() === "" ||
        live.engine.lifecycle.phase === "dead"
      }
      onClick={async () => {
        live.setStartPending(true);
        live.setStartError(null);
        try {
          await live.engine.run(websiteStartCommand(live));
        } catch (error: unknown) {
          live.setStartError(errorKind(error));
        } finally {
          live.setStartPending(false);
        }
      }}
    >
      Continue in extension
    </Button>
  );
}

function EngineButton({
  engine,
  testId,
  command,
  disabled = false,
  loading = false,
  fullWidth = false,
  variant = "contained",
  size,
  tooltipTitle,
  sx,
  startIcon,
  iconOnly = false,
  onError,
  onSuccess,
  children,
}: {
  engine: EngineState;
  testId: string;
  command: () => Parameters<EngineState["run"]>[0];
  disabled?: boolean;
  loading?: boolean;
  fullWidth?: boolean;
  variant?: ButtonProps["variant"];
  size?: ButtonProps["size"];
  tooltipTitle?: string;
  sx?: ButtonProps["sx"];
  startIcon?: ButtonProps["startIcon"];
  iconOnly?: boolean;
  onError?: (error: SwapSetupErrorKind | null) => void;
  onSuccess?: () => void;
  children: React.ReactNode;
}) {
  return (
    <PromiseInvokeButton
      variant={variant}
      size={size}
      contextRequirement={false}
      displayErrorSnackbar
      {...(iconOnly ? {} : { fullWidth })}
      disabled={disabled || engine.lifecycle.phase === "dead"}
      isLoadingOverride={loading}
      tooltipTitle={tooltipTitle}
      sx={sx}
      startIcon={startIcon}
      isIconButton={iconOnly}
      onInvoke={async () => {
        onError?.(null);
        const request = command();
        try {
          await engine.run(request);
          onSuccess?.();
        } catch (error: unknown) {
          onError?.(errorKind(error));
          throw error;
        } finally {
          if (
            request.cmd === "sync_wallet" ||
            request.cmd === "full_scan_wallet"
          ) {
            await new Promise((resolve) => window.setTimeout(resolve, 500));
          }
        }
      }}
      data-testid={testId}
    >
      {children}
    </PromiseInvokeButton>
  );
}
