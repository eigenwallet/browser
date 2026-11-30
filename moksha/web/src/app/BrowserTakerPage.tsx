import { PROMPT_WINDOW } from "@/extension/prompt/promptWindow";
import WebsiteControlDialog from "@/extension/website-control/WebsiteControlDialog";
import ExtensionHome from "@/extension/home/ExtensionHome";
import ExtensionConnectionStatus from "@/extension/home/ExtensionConnectionStatus";
import ExtensionSiteSettings from "@/extension/sites/ExtensionSiteSettings";
import ExtensionEngineControls from "@/extension/home/ExtensionEngineControls";
import RecoveryModeNotice from "@/extension/home/RecoveryModeNotice";
import WalletSetupWizard from "@/extension/wallet-setup/WalletSetupWizard";
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
} from "@mui/material";
import defaultMoneroNodes from "../../../default-monero-nodes.json";
import { useEffect, useState } from "react";
import { shallowEqual } from "react-redux";
import { useSnackbar } from "notistack";
import { SWAP_CONTENT_MAX_WIDTH } from "gui-shared/components";
import { useAppDispatch } from "gui-shared/store";
import {
  moneroNodeSuggestionsLoaded,
  selectActiveWallet,
} from "@/state/browserSettingsSlice";
import { selectAnySwapDriverLive } from "@/state/swapsSlice";
import {
  selectExtensionConnection,
  selectExtensionReviews,
  selectRecoveryMode,
} from "@/state/engineSlice";
import { engineDeath } from "@/protocol/engineLifecycle";
import { selectMakerOfferView, type MakerOfferView } from "@/features/swap-setup/makerOffer";
import { useBrowserSelector } from "@/state/store";
import { useEngine, useReloadEngine } from "@/engine-client/useEngine";
import { useWalletSyncRecovery } from "@/features/wallet/useWalletAutoSync";
import { walletIsSyncing, walletSyncFailures } from "@/features/wallet/walletOperationViews";
import BrowserAppShell from "./BrowserAppShell";
import BrowserDiagnosticsPanel from "@/features/diagnostics/BrowserDiagnosticsPanel";
import BrowserSettingsPanel from "@/features/settings/BrowserSettingsPanel";
import CaptchaDialogs from "@/features/captcha/CaptchaDialogs";
import EngineLoadPage from "./EngineLoadPage";
import OpenSwapsNotice from "@/features/swap/OpenSwapsNotice";
import WalletSyncStatus from "@/features/wallet/WalletSyncStatus";
import SwapBackupNotice from "@/extension/backup/SwapBackupNotice";
import {
  openExtensionWallet,
  subscribeExtensionOpenFailure,
  usesExtension,
} from "@/engine-client/extensionTransport";
import {
  ExtensionAction,
  ExtensionConnectPage,
  ExtensionNotice,
} from "@/website/ExtensionNotice";
import { EngineButton } from "@/shared/ui/takerCommonViews";
import { EngineDeathPane } from "@/features/engine-status/engineDeathViews";
import { WalletSetupRetry, WalletSetupFailurePane } from "@/extension/wallet-setup/walletSetupViews";
import {
  WalletPage,
  GetBitcoinButton,
  BitcoinBalance,
} from "@/features/wallet/walletPageViews";
import { PromptWindow } from "@/extension/prompt/promptWindowViews";
import { WebsiteStartSync } from "@/extension/website-control/websiteStartViews";
import { ExtensionActivity, SwapPage } from "@/features/swap/swapPageViews";
import {
  selectWallet,
  selectWalletSetupInProgress,
  selectWalletSetupError,
  selectWalletSetup,
  selectWalletOperations,
} from "@/state/walletSlice";

export default function BrowserTakerPage() {
  const extensionConnection = useBrowserSelector(selectExtensionConnection);
  const engine = useEngine();
  const syncErrors = useBrowserSelector(
    (state) =>
      walletSyncFailures(
        selectWalletOperations(state),
        selectWallet(state) != null,
      ).map((failure) => failure.error),
    shallowEqual,
  );
  const [captchaBarSlot, setCaptchaBarSlot] = useState<HTMLElement | null>(
    null,
  );
  const anySwapRunning = useBrowserSelector(selectAnySwapDriverLive);
  useWalletSyncRecovery({
    engine,
    failed: syncErrors.length > 0,
    swapRunning: anySwapRunning,
  });
  const reopeningWallet = useBrowserSelector(
    (state) =>
      !usesExtension &&
      selectActiveWallet(state) !== null &&
      selectWalletSetup(state) === null &&
      !selectWalletSetupInProgress(state),
  );
  const restart = useReloadEngine();
  const recovering = useBrowserSelector(selectRecoveryMode);
  const setupFailed = useBrowserSelector(
    (state) => selectWalletSetupError(state) != null,
  );
  const dispatch = useAppDispatch();
  const connection = useBrowserSelector(
    (state) => makerConnectionPresentation(selectMakerOfferView(state)),
    shallowEqual,
  );
  useEffect(() => {
    dispatch(moneroNodeSuggestionsLoaded(defaultMoneroNodes));
  }, [dispatch]);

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
  const pending = useBrowserSelector(selectExtensionReviews);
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
