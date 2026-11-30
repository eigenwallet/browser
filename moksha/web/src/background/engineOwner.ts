import { WalletOperationKind, type Command } from "gui-shared/models";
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
import * as heldControl from "@/extension/website-control/websiteControl";
import * as heldStart from "@/extension/website-control/websiteStart";
import { extensionCaptchas } from "@/extension/captcha/connectedCaptcha";
import { cancelQuestions, waitingQuestionIds } from "@/extension/website-control/promptQuestions";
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
  loadOlderPastSwaps,
  refreshPastSwaps,
  refreshResumableSwaps,
  refreshWalletTransactions,
  requestMemoryUsage,
  requestMoneroScannerWorkload,
  requestSwapDrivers,
  requestSyncSummary,
  resolveApproval,
  sendCommand,
} from "@/engine-client/engine";
import { browserLogs } from "@/engine-client/logStore";
import { extensionSnapshot } from "@/state/extensionProtocol";
import {
  selectStartBeforeLock,
  selectStartFlows,
} from "@/state/swapsSlice";
import { selectFirstSwapSetupError } from "@/state/swapCardsSlice";
import {
  recoveryModeStarted,
  selectEngineLifecycle,
} from "@/state/engineSlice";
import {
  selectConnectedWebsites,
  selectWebsiteReview,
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
import { selectPastSwapsNextOffset } from "@/state/historySlice";
import { createWorkerConnection, type WorkerConnection } from "./engineConnection";
import { createExtensionEngineHost } from "./extensionEngineHost";
import { installWalletUiHost } from "./walletUiHost";

let owner: WorkerConnection | null = null;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function promptQuestionState() {
  const state = store.getState();
  return {
    review: selectWebsiteReview(state),
    start: selectWebsiteStart(state),
    swaps: state.swaps,
    engineRunning: selectEngineLifecycle(state).phase !== "dead",
  };
}

export function promptQuestionsWaiting(): string[] {
  return waitingQuestionIds(promptQuestionState(), { sent: answerSent });
}

export function cancelPromptQuestions(
  shown: ReadonlySet<string>,
): Promise<void> {
  return cancelQuestions(
    promptQuestionState(),
    {
      sent: answerSent,
      declineReview: async (id) => heldControl.answerWebsiteControl(id, false),
      closeStart: async (id) => heldStart.closeWebsiteStart(id),
      declineOffer: (requestId) => resolveApproval(requestId, false),
      cancelSetup: (swapId) => cancelSwap(swapId, true),
    },
    shown,
  );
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
    case "memory_usage":
      return sharedWebsiteQuery(requestMemoryUsage, "memoryUsage");
    case "monero_scanner_workload":
      return sharedWebsiteQuery(
        requestMoneroScannerWorkload,
        "moneroScannerWorkload",
      );
    case "sync_summary":
      return sharedWebsiteQuery(requestSyncSummary, "syncSummary");
    case "list_swap_drivers":
      return sharedWebsiteQuery(requestSwapDrivers, "swapDrivers");
    case "list_resumable_swaps":
      return sharedWebsiteQuery(refreshResumableSwaps, "resumableSwaps");
    case "list_past_swaps":
      if (command.args.offset === 0)
        return sharedWebsiteQuery(refreshPastSwaps, "pastSwaps");
      if (
        command.args.offset !== selectPastSwapsNextOffset(store.getState())
      ) {
        throw new Error(
          "The swap history changed; reload it before requesting another page",
        );
      }
      return sharedWebsiteQuery(loadOlderPastSwaps, "pastSwaps");
    case "list_wallet_transactions":
      return sharedWebsiteQuery(
        refreshWalletTransactions,
        "walletTransactions",
      );
    default:
      return sendCommand(command);
  }
}

function reportWebsiteFailure(origin: string | null, error: unknown): void {
  browserLogs.record({
    buffer: JSON.stringify({
      timestamp: new Date().toISOString(),
      level: "WARN",
      target: "website_request",
      fields: {
        message: "Website request failed",
        ...(origin === null ? {} : { origin }),
        error: errorMessage(error),
      },
    }),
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
  announceRestart();
  setTimeout(() => location.reload(), 0);
}

async function reportUnfinishedStorageWrite(): Promise<void> {
  const message = `A wallet storage write did not finish within ${RESTART_STORAGE_DEADLINE_MS / 1000} s, so the engine restarted without it. The engine did not act on this write. The browser runs it before any storage request of the restarted engine.`;
  console.error(message);
  browserLogs.record({
    buffer: JSON.stringify({
      timestamp: new Date().toISOString(),
      level: "WARN",
      target: "engine_restart",
      fields: { message },
    }),
  });
  const stored = browserLogs.flush().catch((error: unknown) => {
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
    selectWebsiteReview(state) !== null ||
    selectWebsiteStart(state) !== null ||
    selectStartBeforeLock(state) ||
    selectFirstSwapSetupError(state) !== null
  );
}

export async function startExtensionOwner({
  focusWallet,
  focusPrompt,
}: {
  focusWallet: () => Promise<unknown>;
  focusPrompt: () => Promise<unknown>;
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
      heldControl.endWebsiteControl();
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
  const websites = createExtensionEngineHost({
    worker: worker.worker,
    snapshot: () => extensionSnapshot(store.getState()),
    subscribe: store.subscribe,
    dispatch: store.dispatch,
    execute: executeWebsiteCommand,
    moneroNodes: () => selectMoneroNodes(store.getState()),
    reportFailure: reportWebsiteFailure,
    focusPrompt,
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
  ({ announceRestart } = installWalletUiHost({
    store,
    calls: {
      sendCommand,
      getSeedPhrase,
      getSetupSeed,
      exportWalletBackup,
      answerWebsiteControl: heldControl.answerWebsiteControl,
      confirmWebsiteStart: heldStart.confirmWebsiteStart,
      backWebsiteStart: heldStart.backWebsiteStart,
      closeWebsiteStart: heldStart.closeWebsiteStart,
      cancelCaptcha: (requestId: string) => extensionCaptchas.submit(requestId),
      closeWallet,
      restartInRecovery,
      reloadEngine,
    },
    observeLogs: browserLogs.observe,
  }));

  if (!recovering)
    void startWalletSetup(hydrated).catch((error: unknown) => {
      store.dispatch(walletSetupFailed(errorMessage(error)));
    });
  else store.dispatch(moneroNodeSuggestionsLoaded(defaultMoneroNodes));
  return {
    ...websites,
    attach: async (message: Parameters<typeof websites.attach>[0]) => {
      const attached = await websites.attach(message);
      const state = store.getState();
      if (
        selectWallet(state) === null &&
        selectActiveWallet(state) === null &&
        selectWalletSetup(state) === null &&
        selectActiveWalletOperation(state) !== WalletOperationKind.Setup
      )
        focusWallet().catch((error: unknown) => {
          console.error("Could not open the wallet for setup", error);
        });
      return attached;
    },
  };
}
