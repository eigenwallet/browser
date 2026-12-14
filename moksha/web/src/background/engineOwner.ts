import {
  BitcoinNetwork,
  WalletOperationKind,
  type Command,
} from "gui-shared/models";
import {
  PERSISTED_KEYS,
  persistSettings,
  persistor,
  saveSettings,
  store,
} from "@/state/store";
import { loadExtensionSettingsStorage } from "@/extension/platform/extensionSettingsStorage";
import { extensionRole } from "@/extension/platform/extensionRole";
import { extensionApi } from "@/shared/lib/extensionApi";
import * as heldStart from "@/extension/website-control/websiteStart";
import { extensionCaptchas } from "@/extension/captcha/connectedCaptcha";
import {
  cancelQuestions,
  siteQuestions,
  waitingQuestionIds,
  type PromptQuestion,
} from "@/extension/website-control/promptQuestions";
import { RECOVERY_STARTUP_KEY } from "@/extension/home/recoveryMode";
import defaultMoneroNodes from "../../../default-monero-nodes.json";
import {
  answerSent,
  beginEngineRestart,
  cancelEngineRestart,
  cancelSwap,
  exportWalletBackup,
  getSeedPhrase,
  getSetupSeed,
  installEngineConnection,
  requestSwapDrivers,
  resolveApproval,
  sendCommand,
  supportAuthorization,
} from "@/engine-client/engine";
import { formatJsLog, makeJsLog } from "@/engine-client/jsLog";
import { appendLogs, readLogStorageStats } from "@/engine-client/logArchive";
import { selectStartBeforeLock, selectStartFlows } from "@/state/swapsSlice";
import {
  selectFirstSwapSetupError,
  swapCardCollapsedChanged,
} from "@/state/swapCardsSlice";
import {
  recoveryModeStarted,
  selectEngineLifecycle,
} from "@/state/engineSlice";
import {
  selectConnectedWebsites,
  selectWebsiteStart,
} from "@/state/websitesSlice";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";
import {
  setupWalletCommand,
  walletSetupFailed,
  selectWallet,
  selectWalletSetup,
  selectActiveWalletOperation,
} from "@/state/walletSlice";
import {
  activeWalletCleared,
  activeWalletKept,
  activeWalletMissing,
  moneroNodeSuggestionsLoaded,
  selectActiveWallet,
  selectEndpoints,
  selectMoneroLockConfirmations,
  selectMoneroNodes,
  selectOnChainBackup,
  selectSyncServers,
} from "@/state/browserSettingsSlice";
import {
  type EngineQueryKey,
  selectEngineQuery,
} from "@/state/engineQueriesSlice";
import {
  selectCaptchaChallenges,
  selectCaptchaOtherMethodsRunning,
} from "@/state/captchaSlice";
import {
  createWorkerConnection,
  type WorkerConnection,
} from "./engineConnection";
import {
  createWidgetHost,
  type VerifyPopup,
  type WidgetVerification,
} from "@/widgetHost";
import { loadSwapOrigins } from "@/swapOrigins";
import { createWalletUiHost } from "./walletUiHost";
import { startDevAlerts } from "./devAlerts";
import { devAlertsLoaded } from "@/state/devAlertsSlice";
import { startReleaseCheck } from "./releaseCheck";
import { releaseRead, releaseReadFailed } from "@/state/releaseSlice";
import type { BrowserStorageDiagnostics } from "@/protocol/storageDiagnostics";

let owner: WorkerConnection | null = null;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function promptQuestionState() {
  const state = store.getState();
  return {
    start: selectWebsiteStart(state),
    swaps: state.swaps,
    engineRunning: selectEngineLifecycle(state).phase !== "dead",
  };
}

export function promptQuestionsWaiting(): string[] {
  return waitingQuestionIds(promptQuestionState(), { sent: answerSent });
}

function cancelQuestionsWhere(
  include: (question: PromptQuestion) => boolean,
): Promise<void> {
  return cancelQuestions(
    promptQuestionState(),
    {
      sent: answerSent,
      closeStart: async (id) => heldStart.closeWebsiteStart(id),
      declineOffer: (requestId) => resolveApproval(requestId, false),
      cancelSetup: (swapId) => cancelSwap(swapId, true),
    },
    include,
  );
}

export function cancelPromptQuestions(
  shown: ReadonlySet<string>,
): Promise<void> {
  return cancelQuestionsWhere((question) => shown.has(question.id));
}

function sharedWebsiteQuery(
  start: () => void,
  key: EngineQueryKey,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let started = false;
    const check = () => {
      if (!started) return;
      const result = selectEngineQuery(store.getState(), key);
      if (result.type === "pending") return;
      unsubscribe();
      if (result.type === "ready") resolve();
      else
        reject(
          new Error(
            result.type === "failed"
              ? result.error
              : "The wallet query did not start",
          ),
        );
    };
    const unsubscribe = store.subscribe(check);
    try {
      start();
      started = true;
      check();
    } catch (error) {
      unsubscribe();
      reject(error);
    }
  });
}

async function executeWebsiteCommand(command: Command): Promise<void> {
  switch (command.cmd) {
    case "list_swap_drivers":
      return sharedWebsiteQuery(requestSwapDrivers, "swapDrivers");
    default:
      return sendCommand(command);
  }
}

async function storageDiagnostics(): Promise<BrowserStorageDiagnostics> {
  const manager = navigator.storage as Partial<StorageManager> | undefined;
  const [estimate, logs] = await Promise.all([
    manager?.estimate?.().catch(() => undefined),
    readLogStorageStats().catch(() => null),
  ]);
  return {
    telemetry: owner === null ? null : owner.storageTelemetry(),
    estimate:
      estimate === undefined
        ? null
        : { usage: estimate.usage ?? null, quota: estimate.quota ?? null },
    logs,
  };
}

export function reportWebsiteFailure(
  _origin: string | null,
  error: unknown,
): void {
  const message = `Website request failed: ${errorMessage(error)}`;
  const stack = error instanceof Error ? error.stack : undefined;
  void appendLogs([
    formatJsLog(makeJsLog("background", "WARN", message, stack)),
  ]).catch((writeError: unknown) => {
    console.error("The website failure log line could not be stored", writeError);
  });
}

export async function restartInRecovery(): Promise<void> {
  if (extensionRole !== "owner")
    throw new Error("Only the extension's background page restarts its engine");
  if (selectEngineLifecycle(store.getState()).phase !== "dead")
    throw new Error(
      "Recovery mode is only for a stopped engine; use Restart wallet engine",
    );
  beginEngineRestart();
  try {
    await saveSettings();
    await extensionApi().storage.session.set({ [RECOVERY_STARTUP_KEY]: true });
  } catch (error) {
    cancelEngineRestart();
    throw error;
  }
  await reloadOwnerPage();
}

export async function closeWallet(): Promise<void> {
  await restartOwner(true);
}

export async function reloadEngine(): Promise<void> {
  await restartOwner(false);
}

let announceRestart: () => void = () => {};

async function restartOwner(clearWallet: boolean): Promise<void> {
  if (extensionRole !== "owner" || persistor === null)
    throw new Error("Only the extension's background page restarts its engine");
  beginEngineRestart();
  const activeWallet = selectActiveWallet(store.getState());
  try {
    if (clearWallet) store.dispatch(activeWalletCleared());
    try {
      await saveSettings();
    } catch (error) {
      if (clearWallet && activeWallet !== null)
        store.dispatch(activeWalletKept(activeWallet));
      throw new Error(
        `The settings could not be saved, so nothing was restarted: ${errorMessage(error)}`,
      );
    }
  } catch (error) {
    cancelEngineRestart();
    throw error;
  }
  await reloadOwnerPage();
}

const RESTART_STORAGE_DEADLINE_MS = 10_000;

const RESTART_LOG_DEADLINE_MS = 2_000;

async function reloadOwnerPage(): Promise<void> {
  if (owner === null)
    throw new Error("Only the extension's background page restarts its engine");
  owner.worker.terminate();
  if (
    !(await settlesWithin(owner.storageSettled(), RESTART_STORAGE_DEADLINE_MS))
  )
    await reportUnfinishedStorageWrite();
  const restartLog = appendLogs([
    formatJsLog(
      makeJsLog(
        "background",
        "INFO",
        "Terminating engine worker and reloading background page",
      ),
    ),
  ]).catch(() => undefined);
  await settlesWithin(restartLog, RESTART_LOG_DEADLINE_MS);
  announceRestart();
  setTimeout(() => location.reload(), 0);
}

async function reportUnfinishedStorageWrite(): Promise<void> {
  const message = `A wallet storage write did not finish within ${RESTART_STORAGE_DEADLINE_MS / 1000} s, so the engine restarted without it. The engine did not act on this write. The browser runs it before any storage request of the restarted engine.`;
  console.error(message);
  const stored = appendLogs([
    formatJsLog(makeJsLog("background", "WARN", message)),
  ]).catch((error: unknown) => {
    console.error("The restart log line could not be stored", error);
  });
  if (!(await settlesWithin(stored, RESTART_LOG_DEADLINE_MS)))
    console.error("The restart log line was not stored before the reload");
}

function settlesWithin(promise: Promise<void>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    void promise.then(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

async function startWalletSetup(hydrated: Promise<void>): Promise<void> {
  await hydrated;
  store.dispatch(moneroNodeSuggestionsLoaded(defaultMoneroNodes));
  const fingerprint = selectActiveWallet(store.getState());
  const loaded = await new Promise<boolean>((resolve) => {
    const check = () => {
      const lifecycle = selectEngineLifecycle(store.getState());
      if (lifecycle.phase === "dead") resolve(false);
      else if (lifecycle.phase === "ready") resolve(true);
      else return false;
      return true;
    };
    if (check()) return;
    const unsubscribe = store.subscribe(() => {
      if (check()) unsubscribe();
    });
  });
  if (!loaded) return;

  const unsubscribe =
    fingerprint === null
      ? () => {}
      : store.subscribe(() => {
          const state = store.getState();
          if (
            selectEngineLifecycle(state).phase === "dead" ||
            selectWallet(state) !== null
          ) {
            unsubscribe();
            return;
          }
          const request = selectWalletSetup(state);
          if (request === null || request.answered) return;
          unsubscribe();
          if (request.step.type === "ChooseSeed")
            store.dispatch(
              activeWalletMissing(
                "The wallet opened last time is no longer stored in this browser. Choose how to continue.",
              ),
            );
        });
  const state = store.getState();
  try {
    await sendCommand(
      setupWalletCommand(
        selectEndpoints(state).esploraUrl,
        selectSyncServers(state),
        BUILD_NETWORK,
        selectMoneroLockConfirmations(state),
        selectOnChainBackup(state),
        fingerprint,
      ),
    );
  } catch (error) {
    unsubscribe();
    store.dispatch(walletSetupFailed(errorMessage(error)));
  }
}

function announceQuestions(
  focusWallet: () => Promise<unknown>,
  focusPrompt: () => Promise<unknown>,
): void {
  const announced = new Set<string>();
  const announce = (id: string, focus: () => Promise<unknown>) => {
    announced.add(id);
    focus().catch((error: unknown) => {
      console.error(`Could not open the wallet for request ${id}`, error);
    });
  };
  const check = () => {
    const state = store.getState();
    const approvals = [
      ...Object.values(state.rpc.state.approvalRequests)
        .filter((approval) => approval.request_status.state === "Pending")
        .map((approval) => approval.request_id),
      ...Object.values(selectStartFlows(state))
        .filter((flow) => flow.request.step.type === "Approve")
        .map((flow) => flow.request.request_id),
    ];
    for (const id of approvals)
      if (id != null && !announced.has(id)) announce(id, focusPrompt);
    if (selectConnectedWebsites(state).length > 0) return;
    for (const { request_id } of selectCaptchaChallenges(state))
      if (
        !selectCaptchaOtherMethodsRunning(state).includes(request_id) &&
        !announced.has(request_id)
      )
        announce(request_id, focusWallet);
  };
  store.subscribe(check);
}

export function promptPending(): boolean {
  const state = store.getState();
  return (
    selectWebsiteStart(state) !== null ||
    selectStartBeforeLock(state) ||
    selectFirstSwapSetupError(state) !== null
  );
}

export async function startEngineOwner({
  focusWallet,
  focusSwaps,
  focusPrompt,
  verifyWidget,
}: {
  focusWallet: () => Promise<unknown>;
  focusSwaps: () => Promise<unknown>;
  focusPrompt: () => Promise<unknown>;
  verifyWidget: (
    info: WidgetVerification & { wallet: string | null },
    privateWindow: boolean,
    popup: VerifyPopup,
  ) => Promise<unknown>;
}) {
  if (extensionRole !== "owner")
    throw new Error("Only the extension's background page owns the engine");
  const hydrated = persistSettings(
    await loadExtensionSettingsStorage(PERSISTED_KEYS),
  );
  const worker = createWorkerConnection();
  owner = worker;
  installEngineConnection({
    ...worker,
    close: () => {
      worker.close();
      heldStart.endWebsiteStart();
    },
  });
  const session = extensionApi().storage.session;
  const recovering =
    (await session.get(RECOVERY_STARTUP_KEY))[RECOVERY_STARTUP_KEY] === true;
  if (recovering) {
    await session.remove(RECOVERY_STARTUP_KEY);
    store.dispatch(recoveryModeStarted());
  }
  const origins = await loadSwapOrigins(extensionApi().storage.local);
  const openWallet = () => (promptPending() ? focusPrompt() : focusWallet());
  const widgets = createWidgetHost({
    worker: worker.worker,
    state: store.getState,
    subscribe: store.subscribe,
    dispatch: store.dispatch,
    execute: executeWebsiteCommand,
    moneroNodes: () => selectMoneroNodes(store.getState()),
    reportFailure: reportWebsiteFailure,
    focusPrompt,
    openWallet,
    openSwap: (swapId) => {
      store.dispatch(swapCardCollapsedChanged({ swapId, collapsed: false }));
      return focusSwaps();
    },
    cancelSetup: (origin, privateWindow) =>
      cancelQuestionsWhere(
        siteQuestions(origin, privateWindow, (swapId) =>
          origins.startedOn(swapId, origin, privateWindow),
        ),
      ),
    verifyWidget: (widget, privateWindow, popup) => {
      const wallet = selectWallet(store.getState());
      const label =
        wallet === null
          ? null
          : `${wallet.fingerprint.slice(0, 8)} (${wallet.network})`;
      return verifyWidget({ ...widget, wallet: label }, privateWindow, popup);
    },
    origins,
    swapAddresses: () => {
      const { moneroAddress, bitcoinRefundAddress } = selectEndpoints(
        store.getState(),
      );
      return {
        monero_receive_address: moneroAddress.trim(),
        bitcoin_refund_address: bitcoinRefundAddress?.trim() || undefined,
      };
    },
  });
  announceQuestions(focusWallet, focusPrompt);
  const walletUi = createWalletUiHost({
    store,
    calls: {
      sendCommand,
      getSeedPhrase,
      getSetupSeed,
      supportAuthorization,
      exportWalletBackup,
      confirmWebsiteStart: heldStart.confirmWebsiteStart,
      backWebsiteStart: heldStart.backWebsiteStart,
      closeWebsiteStart: heldStart.closeWebsiteStart,
      openWallet,
      cancelCaptcha: (requestId: string) => extensionCaptchas.submit(requestId),
      storageDiagnostics,
      closeWallet,
      restartInRecovery,
      reloadEngine,
    },
  });
  announceRestart = walletUi.announceRestart;
  const alertUrl = import.meta.env.VITE_ALERT_URL;
  if (typeof alertUrl === "string")
    void hydrated.then(() => {
      const read = startDevAlerts(
        alertUrl,
        import.meta.env.VITE_MOKSHA_VERSION,
        (alerts) => store.dispatch(devAlertsLoaded(alerts)),
      );
      let held = selectWebsiteStart(store.getState()) !== null;
      store.subscribe(() => {
        const holds = selectWebsiteStart(store.getState()) !== null;
        if (holds && !held) read();
        held = holds;
      });
    });
  const websiteUrl = import.meta.env.VITE_WEBSITE_URL;
  const latestReleaseUrl = import.meta.env.VITE_LATEST_RELEASE_URL;
  if (
    typeof websiteUrl === "string" &&
    typeof latestReleaseUrl === "string" &&
    BUILD_NETWORK === BitcoinNetwork.Mainnet
  )
    startReleaseCheck(
      websiteUrl,
      latestReleaseUrl,
      import.meta.env.VITE_MOKSHA_VERSION,
      (release) => store.dispatch(releaseRead(release)),
      (error) => store.dispatch(releaseReadFailed(error)),
    );

  console.info(
    recovering
      ? "Starting engine owner in recovery mode"
      : "Starting engine owner",
  );
  if (!recovering)
    void startWalletSetup(hydrated).catch((error: unknown) => {
      store.dispatch(walletSetupFailed(errorMessage(error)));
    });
  else store.dispatch(moneroNodeSuggestionsLoaded(defaultMoneroNodes));
  return { widgets, walletUi };
}
