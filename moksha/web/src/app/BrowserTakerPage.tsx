import { PROMPT_WINDOW } from "@/extension/prompt/promptWindow";
import ExtensionHome from "@/extension/home/ExtensionHome";
import ExtensionSiteSettings from "@/extension/sites/ExtensionSiteSettings";
import {
  CLOSE_WALLET_HELP,
  CloseWalletButton,
} from "@/extension/home/ExtensionEngineControls";
import RecoveryModeNotice from "@/extension/home/RecoveryModeNotice";
import {
  SetupTips,
  setupTipsOpen,
  useSetupTips,
} from "@/extension/setup/SetupTips";
import WalletSetupWizard from "@/extension/wallet-setup/WalletSetupWizard";
import { Box } from "@mui/material";
import defaultMoneroNodes from "../../../default-monero-nodes.json";
import { useEffect, useState } from "react";
import { shallowEqual } from "react-redux";
import { SWAP_CONTENT_MAX_WIDTH } from "gui-shared/components";
import { useAppDispatch } from "gui-shared/store";
import {
  moneroNodeSuggestionsLoaded,
  selectActiveWallet,
} from "@/state/browserSettingsSlice";
import { selectAnySwapDriverLive } from "@/state/swapsSlice";
import { selectRecoveryMode } from "@/state/engineSlice";
import { selectMakerOfferView, type MakerOfferView } from "@/features/swap-setup/makerOffer";
import { useBrowserSelector } from "@/state/store";
import { useEngine, useReloadEngine } from "@/engine-client/useEngine";
import { useWalletSyncRecovery } from "@/features/wallet/useWalletAutoSync";
import {
  selectWalletSyncErrors,
  walletIsSyncing,
} from "@/features/wallet/walletOperationViews";
import SupportChat from "@/features/support/SupportChat";
import BrowserAppShell, { StartingAppShell } from "./BrowserAppShell";
import DevAlerts from "@/features/dev-alerts/DevAlerts";
import ReleaseNotice from "@/features/release/ReleaseNotice";
import { BaseControls } from "./walletWindowTheme";
import BrowserStatusBar from "./BrowserStatusBar";
import BrowserDiagnosticsPanel from "@/features/diagnostics/BrowserDiagnosticsPanel";
import {
  BitcoinNodeSettings,
  MoneroNodeSettings,
  SwapSettings,
  SyncServerSettings,
} from "@/features/settings/settingsSectionViews";
import EngineSettings, { enginePhase } from "@/features/settings/EngineSettings";
import { SettingRow } from "@/features/settings/SettingRow";
import AppearanceSettings from "@/features/settings/AppearanceSettings";
import CaptchaDialogs from "@/features/captcha/CaptchaDialogs";
import EngineLoadPage from "./EngineLoadPage";
import WalletSyncStatus from "@/features/wallet/WalletSyncStatus";
import SwapBackupNotice from "@/extension/backup/SwapBackupNotice";
import { EngineButton } from "@/shared/ui/takerCommonViews";
import { EngineDeathPane } from "@/features/engine-status/engineDeathViews";
import { WalletSetupRetry, WalletSetupFailurePane } from "@/extension/wallet-setup/walletSetupViews";
import {
  BitcoinBalance,
  GetBitcoinButton,
  PastSwaps,
  WalletActivityPane,
  WalletScreen,
  WalletSettings,
} from "@/features/wallet/walletPageViews";
import { WalletRecoveryView } from "@/features/wallet/walletRecoveryViews";
import { WithdrawScreen } from "@/features/withdraw/WithdrawScreen";
import {
  PromptWindow,
  PromptWindowFrame,
} from "@/extension/prompt/promptWindowViews";
import { ExtensionActivity } from "@/extension/home/ExtensionActivity";
import {
  selectWalletSetupInProgress,
  selectWalletSetupShown,
  selectWalletSetup,
  selectWalletScreensEnabled,
} from "@/state/walletSlice";

export default function BrowserTakerPage() {
  const engine = useEngine();
  const syncErrors = useBrowserSelector(selectWalletSyncErrors, shallowEqual);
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
      selectActiveWallet(state) !== null &&
      selectWalletSetup(state) === null &&
      !selectWalletSetupInProgress(state),
  );
  const walletScreensEnabled = useBrowserSelector(selectWalletScreensEnabled);
  const restart = useReloadEngine();
  const recovering = useBrowserSelector(selectRecoveryMode);
  const setupShown =
    useBrowserSelector(selectWalletSetupShown) && !recovering;
  const dispatch = useAppDispatch();
  const connection = useBrowserSelector(
    (state) => makerConnectionPresentation(selectMakerOfferView(state)),
    shallowEqual,
  );
  useEffect(() => {
    dispatch(moneroNodeSuggestionsLoaded(defaultMoneroNodes));
  }, [dispatch]);
  const setupTips = useSetupTips(!PROMPT_WINDOW);

  const balance = <BitcoinBalance engine={engine} variant="inherit" />;

  const { lifecycle } = engine;
  if (
    PROMPT_WINDOW &&
    (lifecycle.phase === "dead" || lifecycle.phase === "ready")
  )
    return <PromptWindow engine={engine} />;
  if (lifecycle.phase === "dead" && !lifecycle.wasReady)
    return (
      <EngineLoadPage
        death={lifecycle.death}
        onReload={restart.reload}
        reloadError={restart.error}
      />
    );
  if (lifecycle.phase !== "ready" && lifecycle.phase !== "dead")
    return PROMPT_WINDOW ? <PromptWindowFrame /> : <StartingAppShell />;

  return (
    <>
      <CaptchaDialogs barSlot={captchaBarSlot} />
      <SwapBackupNotice />
      <BrowserAppShell
        walletReady={engine.walletOpen}
        reopeningWallet={reopeningWallet}
        walletScreensEnabled={walletScreensEnabled}
        headerNotice={
          <>
            <WalletSyncStatus
              errors={syncErrors}
              syncing={walletIsSyncing(
                engine.walletOpen,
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
            <DevAlerts />
            <ReleaseNotice />
            <EngineDeathPane engine={engine} />
            <WalletSetupFailurePane />
          </Box>
        }
        setup={
          setupShown
            ? (shown) => (
                <WalletSetupWizard
                  shown={shown}
                  idle={<WalletSetupRetry engine={engine} />}
                />
              )
            : null
        }
        history={<PastSwaps engine={engine} />}
        transactions={<WalletActivityPane engine={engine} />}
        wallet={<WalletScreen engine={engine} />}
        withdraw={<WithdrawScreen engine={engine} />}
        recovery={<WalletRecoveryView />}
        engineState={enginePhase(lifecycle)}
        setupTipsOpen={setupTipsOpen(setupTips)}
        settings={{
          appearance: (
            <Box sx={{ display: "grid", gap: 3 }}>
              <SetupTips settings={setupTips} />
              <AppearanceSettings />
            </Box>
          ),
          bitcoin: <BitcoinNodeSettings />,
          monero: <MoneroNodeSettings />,
          sync: <SyncServerSettings />,
          swap: <SwapSettings />,
          sites: <ExtensionSiteSettings />,
          wallet: (
            <WalletSettings
              engine={engine}
              actions={
                <SettingRow
                  title="Close wallet"
                  help={CLOSE_WALLET_HELP}
                  control={<CloseWalletButton />}
                />
              }
            />
          ),
          engine: <EngineSettings lifecycle={lifecycle} />,
        }}
        diagnostics={(page) => (
          <BrowserDiagnosticsPanel
            {...page}
            maker={connection}
            faucet={
              import.meta.env.VITE_NETWORK === "mainnet" ? null : (
                <GetBitcoinButton />
              )
            }
          />
        )}
        supportChat={<SupportChat />}
        statusBar={
          <BrowserStatusBar
            engine={engine}
            walletScreensEnabled={walletScreensEnabled}
            balance={balance}
          />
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
          <ExtensionHome
            setup={recovering ? <RecoveryModeNotice /> : null}
            swaps={
              <BaseControls>
                <ExtensionActivity engine={engine} />
              </BaseControls>
            }
          />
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
