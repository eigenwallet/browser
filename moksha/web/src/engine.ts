import { extensionDetected, extensionReconnected } from "./browserTakerSlice";
import { type SyncSummary, SwapSetupErrorKind } from "gui-shared/models";
import { EngineCommandError, parseSwapSetupErrorKind } from "./swapSetupErrors";
import {
  persistor,
  saveSettings,
  setWalletUiForwarding,
  store,
  storeHydrated,
} from "./store";
import { extensionRole } from "./extensionRole";
import { engineBusyError, reportEngineBusy } from "./engineBusy";
import { extensionApi } from "./extensionApi";
import { extensionStorageBridge } from "./extensionStorage";
import { connectWalletUi } from "./walletUiClient";
import {
  backgroundStartupFailure,
  recoverBackground,
} from "./backgroundBootstrap";
import type { WalletUiExtras } from "./walletUiProtocol";
import {
  answerWebsiteControl,
  endWebsiteControl,
  subscribeWebsiteControl,
  websiteControlReceived,
  websiteControlSnapshot,
} from "./websiteControl";
import {
  closeWebsiteStart,
  confirmWebsiteStart,
  endWebsiteStart,
  subscribeWebsiteStart,
  websiteStartReceived,
  websiteStartSnapshot,
} from "./websiteStart";
import {
  connectedSiteSnapshot,
  connectedSitesReceived,
  connectedWebsiteSnapshot,
  subscribeConnectedWebsites,
} from "./extensionConnections";
import {
  subscribeWebsiteRequests,
  websiteRequestCount,
  websiteRequestCountReceived,
} from "./extensionActivity";
import type { EngineDeath, EngineLoad } from "./engineLifecycle";
import { extensionCaptchas } from "./connectedCaptcha";
import { cancelQuestions, waitingQuestionIds } from "./promptQuestions";
import {
  RECOVERY_STARTUP_KEY,
  recoveryModeReceived,
  recoveryModeSnapshot,
  subscribeRecoveryMode,
} from "./recoveryMode";
import type { LogStore } from "./logStore";
import defaultMoneroNodes from "../../default-monero-nodes.json";
import { parseEngineMessage } from "./engineMessages";
import { browserCrashes, crashReplica } from "./engineCrashes";
import { browserLogs } from "./logStore";
import { ExtensionTransport, usesExtension } from "./extensionTransport";
import {
  extensionSnapshot,
  extensionSnapshotReceived,
  type ExtensionSnapshot,
  type WebsiteStartCommand,
} from "./extensionProtocol";
import type { EngineQueryStatus } from "./engineQuery";
import {
  type ApprovalRequest,
  type BitcoinLockAmountInput,
  BitcoinLockEstimatePurpose,
  type Command,
  type CommandRequest,
  type EngineEvent,
  type LockBitcoinApproval,
  type SwapStartResponse,
  type WalletSetupResponse,
  type BitcoinNetwork,
  type WalletBackupExport,
  WalletOperationKind,
} from "gui-shared/models";
import {
  approvalEventReceived,
  connectionChangeReceived,
  peerStateCleared,
  quotesProgressReceived,
} from "gui-shared/store";
import {
  autoResumeFailed,
  autoResumeRequested,
  autoResumeSucceeded,
  browserWalletChanged,
  swapDriverQueryStopped,
  swapDriverTransitionReceived,
  swapDriversFailed,
  swapDriversReceived,
  swapDriversRequested,
  swapDriversSucceeded,
  swapProgressReceived,
  swapStartStepReceived,
  selectFirstSwapSetupError,
  selectStartBeforeLock,
} from "./browserSwapsSlice";
import {
  bitcoinLockEstimateFailed,
  bitcoinLockEstimateReceived,
  bitcoinLockEstimateRequested,
  bitcoinLockEstimateSucceeded,
  bitcoinWalletStatusReceived,
  captchaChallengeReceived,
  captchaRequested,
  captchaRequestSettled,
  captchaFinished,
  engineDeathReceived,
  engineQueriesStopped,
  engineLoadChanged,
  makerQuoteReceived,
  makerSubscribed,
  peerConnectionStatusReceived,
  dialErrorReceived,
  redialScheduledReceived,
  memoryUsageFailed,
  memoryUsageReceived,
  memoryUsageRequested,
  memoryUsageSucceeded,
  moneroScannerWorkloadFailed,
  moneroScannerWorkloadReceived,
  moneroScannerWorkloadRequested,
  moneroScannerWorkloadSucceeded,
  apolloStatusFailed,
  apolloStatusReceived,
  apolloStatusRequested,
  apolloStatusSucceeded,
  pastSwapsFailed,
  pastSwapsReceived,
  pastSwapsReloaded,
  pastSwapsRequested,
  pastSwapsSucceeded,
  resumableSwapsFailed,
  resumableSwapsReceived,
  resumableSwapsRequested,
  resumableSwapsSucceeded,
  syncSummaryFailed,
  syncSummaryReceived,
  syncSummaryRequested,
  syncSummarySucceeded,
  walletOperationStarted,
  walletOperationFinished,
  walletReady,
  walletSetupStepReceived,
  walletTransactionsFailed,
  walletTransactionsReceived,
  walletTransactionsRequested,
  walletTransactionsSucceeded,
  activeWalletCleared,
  activeWalletKept,
  activeWalletMissing,
  moneroNodeSuggestionsLoaded,
  selectEndpoints,
  selectSyncServers,
  setupWalletCommand,
  walletSetupFailed,
} from "./browserTakerSlice";

type CommandDiscriminant = Command["cmd"];

const buildVersion = new URL(import.meta.url).pathname;

function versionedAssetUrl(asset: string): URL {
  const url = new URL(asset, document.baseURI);
  url.searchParams.set("v", buildVersion);
  return url;
}

if (extensionRole === "rejected")
  throw new Error("Only the extension's background view may start the engine");

function ownerWorker(): OwnerWorker {
  const worker = new Worker(versionedAssetUrl("extension-worker.js"), {
    type: "module",
  });
  const storageSettled = extensionStorageBridge()(worker);
  return { worker, storageSettled };
}

interface OwnerWorker {
  worker: Worker;
  storageSettled: () => Promise<void>;
}

const owner = extensionRole === "owner" ? ownerWorker() : null;

const worker =
  owner !== null
    ? owner.worker
    : extensionRole === "ui"
      ? null
      : new ExtensionTransport();

const uiClient =
  extensionRole === "ui"
    ? connectWalletUi({
        runtime: extensionApi().runtime,
        dispatch: store.dispatch,
        extrasReceived: (extras: WalletUiExtras) => {
          websiteControlReceived(extras.websiteControl, async (id, allow) => {
            await delegate("answerWebsiteControl", [id, allow]);
          });
          websiteStartReceived(
            extras.websiteStart,
            async (id) => {
              await delegate("confirmWebsiteStart", [id]);
            },
            async (id) => {
              await delegate("closeWebsiteStart", [id]);
            },
          );
          connectedSitesReceived(extras.connectedSites);
          websiteRequestCountReceived(extras.websiteRequests);
          extensionCaptchas.received(extras.captchas, async (id) => {
            await delegate("cancelCaptcha", [id]);
          });
          crashReplica?.received(extras.crashes);
          recoveryModeReceived(extras.recovery);
        },
        reload: () => location.reload(),
        startupFailure: () => backgroundStartupFailure(),
      })
    : null;
if (uiClient !== null) {
  setWalletUiForwarding(uiClient.forward);
  crashReplica?.connect(() => delegateQuery("clearCrashes"));
}

function delegate(name: string, args: unknown[]): Promise<unknown> {
  if (uiClient === null)
    throw new Error("Only a wallet tab delegates engine calls");
  return uiClient.call(name, args);
}

function delegateQuery(name: string, args: unknown[] = []): void {
  delegate(name, args).catch((error: unknown) => {
    console.error(`The extension could not run ${name}`, error);
  });
}

interface EngineLoadMessage {
  engineLoad: EngineLoad;
}

interface EngineWasmHashMessage {
  engineWasmHash: string;
}

interface EngineDiedMessage {
  engineDied: EngineDeath;
}

interface CommandRejectedMessage {
  commandRejected: {
    request_id: string;
    error: string;
    busy?: boolean;
    kind?: unknown;
  };
}

const MEMORY_INTERVAL_MS = 60_000;

export const PAST_SWAPS_PAGE_SIZE = 10;

let memoryTimer: ReturnType<typeof setInterval> | null = null;

let remoteChangesSeen = 0;

function remotelyAppliedChanges(summary: SyncSummary): number {
  if (summary.type !== "Configured") return 0;
  return summary.content.rows.filter(
    (row) =>
      row.local.type === "Applied" && row.local.content.received_remotely,
  ).length;
}

function startMemorySampling(): void {
  if (memoryTimer != null) {
    return;
  }

  requestDiagnostics();
  memoryTimer = setInterval(requestDiagnostics, MEMORY_INTERVAL_MS);
}

function stopMemorySampling(): void {
  if (memoryTimer == null) {
    return;
  }

  clearInterval(memoryTimer);
  memoryTimer = null;
}

export function requestMemoryUsage(): void {
  if (uiClient !== null) return delegateQuery("requestMemoryUsage");
  if (store.getState().browserTaker.memoryStatus.type === "pending") {
    return;
  }

  const requestId = crypto.randomUUID();
  store.dispatch(memoryUsageRequested(requestId));
  sendCommand({ cmd: "memory_usage" }).then(
    () => store.dispatch(memoryUsageSucceeded(requestId)),
    (error: unknown) =>
      store.dispatch(
        memoryUsageFailed({
          request_id: requestId,
          error: errorMessage(error),
        }),
      ),
  );
}

export function requestApolloStatus(): void {
  if (uiClient !== null) return delegateQuery("requestApolloStatus");
  if (store.getState().browserTaker.apolloStatusStatus.type === "pending") {
    return;
  }

  const requestId = crypto.randomUUID();
  store.dispatch(apolloStatusRequested(requestId));
  sendCommand({ cmd: "apollo_status" }).then(
    () => store.dispatch(apolloStatusSucceeded(requestId)),
    (error: unknown) =>
      store.dispatch(
        apolloStatusFailed({
          request_id: requestId,
          error: errorMessage(error),
        }),
      ),
  );
}

export function requestMoneroScannerWorkload(): void {
  if (uiClient !== null) return delegateQuery("requestMoneroScannerWorkload");
  if (
    store.getState().browserTaker.moneroScannerWorkloadStatus.type === "pending"
  ) {
    return;
  }

  const requestId = crypto.randomUUID();
  store.dispatch(moneroScannerWorkloadRequested(requestId));
  sendCommand({ cmd: "monero_scanner_workload" }).then(
    () => store.dispatch(moneroScannerWorkloadSucceeded(requestId)),
    (error: unknown) =>
      store.dispatch(
        moneroScannerWorkloadFailed({
          request_id: requestId,
          error: errorMessage(error),
        }),
      ),
  );
}

type PendingAmountEstimate = {
  requestId: string;
  input: BitcoinLockAmountInput;
};
const waitingAmountEstimates = new Map<
  BitcoinLockEstimatePurpose,
  PendingAmountEstimate
>();
const runningAmountEstimates = new Set<BitcoinLockEstimatePurpose>();

export function requestBitcoinLockEstimate(
  purpose: BitcoinLockEstimatePurpose,
  input: BitcoinLockAmountInput,
): void {
  if (uiClient !== null)
    return delegateQuery("requestBitcoinLockEstimate", [purpose, input]);
  const requestId = crypto.randomUUID();
  store.dispatch(
    bitcoinLockEstimateRequested({ purpose, request_id: requestId }),
  );
  waitingAmountEstimates.set(purpose, { requestId, input });
  if (runningAmountEstimates.has(purpose)) return;
  runningAmountEstimates.add(purpose);
  void drainAmountEstimates(purpose);
}

async function drainAmountEstimates(
  purpose: BitcoinLockEstimatePurpose,
): Promise<void> {
  try {
    while (waitingAmountEstimates.has(purpose)) {
      const { requestId, input } = waitingAmountEstimates.get(purpose)!;
      waitingAmountEstimates.delete(purpose);
      const status =
        store.getState().browserTaker.bitcoinLockEstimateStatus[purpose];
      if (status.type !== "pending" || status.request_id !== requestId)
        continue;
      try {
        await sendCommand({
          cmd: "estimate_bitcoin_lock",
          args: { query_id: requestId, purpose, input },
        });
        store.dispatch(
          bitcoinLockEstimateSucceeded({ purpose, request_id: requestId }),
        );
      } catch (error) {
        store.dispatch(
          bitcoinLockEstimateFailed({
            purpose,
            request_id: requestId,
            error: errorMessage(error),
          }),
        );
      }
    }
  } finally {
    runningAmountEstimates.delete(purpose);
  }
}

export function requestSyncSummary(): void {
  if (uiClient !== null) return delegateQuery("requestSyncSummary");
  if (store.getState().browserTaker.syncSummaryStatus.type === "pending") {
    return;
  }

  const requestId = crypto.randomUUID();
  store.dispatch(syncSummaryRequested(requestId));
  sendCommand({ cmd: "sync_summary" }).then(
    () => store.dispatch(syncSummarySucceeded(requestId)),
    (error: unknown) =>
      store.dispatch(
        syncSummaryFailed({
          request_id: requestId,
          error: errorMessage(error),
        }),
      ),
  );
}

export function requestSwapDrivers(): void {
  if (uiClient !== null) return delegateQuery("requestSwapDrivers");
  if (store.getState().browserSwaps.driversStatus.type === "pending") {
    return;
  }

  const requestId = crypto.randomUUID();
  store.dispatch(swapDriversRequested(requestId));
  sendCommand({ cmd: "list_swap_drivers" }).then(
    () => store.dispatch(swapDriversSucceeded(requestId)),
    (error: unknown) =>
      store.dispatch(
        swapDriversFailed({
          request_id: requestId,
          error: errorMessage(error),
        }),
      ),
  );
}

function requestDiagnostics(): void {
  requestMemoryUsage();
  requestMoneroScannerWorkload();
  requestApolloStatus();
  requestSwapDrivers();
  if (store.getState().browserTaker.wallet != null) {
    requestSyncSummary();
    refreshResumableSwaps();
  }
}

function configuredMoneroNodes(): string[] {
  const taker = store.getState().browserTaker;
  return taker.endpoints[taker.network].moneroNode
    .split(/\r?\n/)
    .map((url) => url.trim())
    .filter(Boolean);
}

const AUTO_RESUME_FIRST_RETRY_MS = 500;
const AUTO_RESUME_MAX_RETRY_MS = 30_000;
const AUTO_RESUME_RETRY_MULTIPLIER = 2;

type AutoResumeChain = "live" | "superseded" | "engine-gone";

function autoResumeChain(requestId: string): AutoResumeChain {
  const state = store.getState();
  if (state.browserTaker.lifecycle.phase === "dead") {
    return "engine-gone";
  }

  const status = state.browserSwaps.autoResumeStatus;
  if (status.type !== "pending" || status.request_id !== requestId) {
    return "superseded";
  }

  return "live";
}

function autoResumeMustStop(requestId: string, error: string): boolean {
  const chain = autoResumeChain(requestId);
  if (chain === "live") {
    return false;
  }

  if (chain === "engine-gone") {
    store.dispatch(autoResumeFailed({ request_id: requestId, error }));
  }
  return true;
}

function waitForAutoResumeRetry(
  requestId: string,
  delayMs: number,
): Promise<void> {
  return new Promise((resolve) => {
    function stopWaiting(): void {
      clearTimeout(timer);
      unsubscribe();
      resolve();
    }

    const timer = setTimeout(stopWaiting, delayMs);
    const unsubscribe = store.subscribe(() => {
      if (autoResumeChain(requestId) !== "live") {
        stopWaiting();
      }
    });
  });
}

async function driveAutoResume(requestId: string): Promise<void> {
  let retryMs = AUTO_RESUME_FIRST_RETRY_MS;

  for (let attempt = 1; ; attempt += 1) {
    let failure: string;
    try {
      await sendCommand({
        cmd: "resume_all_swaps",
        args: { monero_nodes: configuredMoneroNodes() },
      });
      store.dispatch(autoResumeSucceeded(requestId));
      return;
    } catch (error: unknown) {
      failure = errorMessage(error);
    }

    if (autoResumeMustStop(requestId, failure)) {
      return;
    }

    console.warn(
      `Startup auto-resume attempt ${attempt} failed, retrying in ${retryMs}ms`,
      failure,
    );

    await waitForAutoResumeRetry(requestId, retryMs);
    if (autoResumeMustStop(requestId, failure)) {
      return;
    }

    retryMs = Math.min(
      retryMs * AUTO_RESUME_RETRY_MULTIPLIER,
      AUTO_RESUME_MAX_RETRY_MS,
    );
  }
}

export function requestAutoResume(): void {
  if (uiClient !== null) return delegateQuery("requestAutoResume");
  if (usesExtension || recoveryModeSnapshot()) return;
  if (store.getState().browserSwaps.autoResumeStatus.type === "pending") {
    return;
  }

  const requestId = crypto.randomUUID();
  store.dispatch(autoResumeRequested(requestId));
  void driveAutoResume(requestId);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface PendingCommand {
  command: CommandDiscriminant;
  answers: string | null;
  resolve: () => void;
  reject: (error: Error) => void;
}

const outstanding = new Map<string, PendingCommand>();

interface PendingSeedPhrase {
  commandDone: boolean;
  seed: string | null;
  resolve: (seed: string) => void;
  reject: (error: Error) => void;
}

const seedPhraseQueries = new Map<string, PendingSeedPhrase>();

interface PendingBackup {
  result: WalletBackupExport | null;
}
const backupQueries = new Map<string, PendingBackup>();

let loadedWasmHash: string | null = null;

function engineDied(death: EngineDeath): void {
  if (store.getState().browserTaker.lifecycle.phase === "dead") {
    return;
  }

  browserCrashes.record({
    id: crypto.randomUUID(),
    occurredAt: new Date().toISOString(),
    network: store.getState().browserTaker.network,
    wasmHash: loadedWasmHash,
    expectedWasmHash: import.meta.env.VITE_ENGINE_WASM_HASH ?? null,
    userAgent: navigator.userAgent,
    detail: death.reason,
  });
  stopMemorySampling();
  worker?.terminate();

  const waiting = [...outstanding.values()];
  outstanding.clear();
  const seedQueries = [...seedPhraseQueries.values()];
  seedPhraseQueries.clear();
  backupQueries.clear();

  for (const pending of waiting) {
    pending.reject(
      new Error(`the engine stopped before ${pending.command} finished`),
    );
  }
  for (const pending of seedQueries) {
    pending.reject(
      new Error("the engine stopped before get_seed_phrase finished"),
    );
  }
  endWebsiteControl();
  endWebsiteStart();

  const queryError = `The engine stopped: ${death.reason}`;
  store.dispatch(swapDriverQueryStopped(queryError));
  store.dispatch(engineQueriesStopped(queryError));
  store.dispatch(engineDeathReceived(death));
}

if (worker !== null) {
  worker.onerror = (event) => {
    const error: unknown = event.error;
    const message = error instanceof Error ? String(error) : event.message;
    const stack =
      error instanceof Error && error.stack
        ? error.stack.startsWith(message)
          ? error.stack
          : `${message}\n${error.stack}`
        : message;
    engineDied({ reason: String(stack || "the worker stopped") });
  };

  worker.onmessageerror = () => {
    engineDied({ reason: "a message from the engine could not be read" });
  };

  worker.onmessage = ({ data }: MessageEvent<string>) => {
    try {
      handleEngineMessage(data);
    } catch (error: unknown) {
      engineDied({
        reason: `The engine message protocol failed: ${errorMessage(error)}`,
      });
    }
  };
}

let extensionNeedsRefresh = true;
function handleEngineMessage(data: string): void {
  const parsed = parseEngineMessage(data);
  if (usesExtension && "extensionConnection" in parsed) {
    const connection = parsed.extensionConnection as {
      state: string;
      detail?: string;
    };
    if (connection.state !== "connected") {
      extensionNeedsRefresh = true;
      const pending = [...outstanding.values()];
      outstanding.clear();
      for (const request of pending)
        request.reject(
          new EngineCommandError(
            "The extension connection closed before the request completed. Check its status in the extension before retrying.",
            SwapSetupErrorKind.ExtensionDisconnected,
          ),
        );
      store.dispatch(engineQueriesStopped("The extension is disconnected"));
    }
    return;
  }
  if (usesExtension && "extensionDetected" in parsed) {
    store.dispatch(extensionDetected());
    return;
  }
  if (usesExtension && "extensionSnapshot" in parsed) {
    const snapshot = parsed.extensionSnapshot as ExtensionSnapshot;
    if (
      snapshot.browserTaker.network !== store.getState().browserTaker.network
    ) {
      throw new Error("The website and extension use different networks");
    }
    if (
      extensionNeedsRefresh &&
      snapshot.browserTaker.lifecycle.phase !== "dead"
    ) {
      store.dispatch(extensionReconnected());
      extensionNeedsRefresh = false;
    }
    if (
      snapshot.browserTaker.wallet?.fingerprint !==
      store.getState().browserTaker.wallet?.fingerprint
    ) {
      store.dispatch(browserWalletChanged());
      store.dispatch(peerStateCleared());
      if (snapshot.browserTaker.wallet !== null)
        store.dispatch(walletReady(snapshot.browserTaker.wallet));
    }
    store.dispatch(extensionSnapshotReceived(snapshot));
    return;
  }
  if (store.getState().browserTaker.lifecycle.phase === "dead") return;
  const message = parsed as unknown as
    | EngineEvent
    | EngineLoadMessage
    | EngineWasmHashMessage
    | EngineDiedMessage
    | CommandRejectedMessage;

  if ("engineLoad" in message) {
    store.dispatch(engineLoadChanged(message.engineLoad));

    if (message.engineLoad.phase === "ready") {
      startMemorySampling();
    }

    return;
  }

  if ("engineWasmHash" in message) {
    loadedWasmHash = message.engineWasmHash;
    const expected = import.meta.env.VITE_ENGINE_WASM_HASH;
    if (
      expected != null &&
      expected !== "" &&
      expected !== message.engineWasmHash
    ) {
      engineDied({
        reason:
          `This page was built against a different engine (expected ${expected}, ` +
          `loaded ${message.engineWasmHash}). They cannot talk to each other, so ` +
          `nothing here would work. Reload; if it persists the deployment is ` +
          `half-built and needs rebuilding.`,
      });
    }
    return;
  }

  if ("engineDied" in message) {
    engineDied(message.engineDied);
    return;
  }

  if ("commandRejected" in message) {
    const rejection = message.commandRejected;
    const pending = outstanding.get(rejection.request_id);
    if (pending == null) {
      engineDied({
        reason: `The engine rejected unknown request ${rejection.request_id}: ${rejection.error}`,
      });
      return;
    }

    outstanding.delete(rejection.request_id);
    const error =
      rejection.busy === true
        ? engineBusyError(rejection.error)
        : new EngineCommandError(
            rejection.error,
            parseSwapSetupErrorKind(rejection.kind),
          );
    reportEngineBusy(error);
    pending.reject(error);
    return;
  }

  switch (message.channelName) {
    case "SwapProgress":
      store.dispatch(swapProgressReceived(message.event));
      refreshWalletTransactions();
      break;

    case "CliLog":
      browserLogs.record(message.event);
      break;

    case "WalletReady":
      remoteChangesSeen = 0;
      store.dispatch(browserWalletChanged());
      store.dispatch(peerStateCleared());
      store.dispatch(walletReady(message.event));
      if (!usesExtension) requestAutoResume();
      requestSyncSummary();
      refreshResumableSwaps();
      refreshPastSwaps();
      refreshWalletTransactions();
      requestSwapDrivers();
      break;
    case "WalletSetup":
      store.dispatch(walletSetupStepReceived(message.event));
      break;
    case "CaptchaChallenge":
      store.dispatch(
        captchaChallengeReceived({
          ...message.event,
          received_at_ms: Date.now(),
        }),
      );
      break;
    case "CaptchaFinished":
      store.dispatch(captchaFinished(message.event));
      break;
    case "CaptchaRequestSettled":
      store.dispatch(captchaRequestSettled(message.event.error ?? null));
      break;
    case "SwapStart":
      store.dispatch(swapStartStepReceived(message.event));
      if (
        message.event.step.type === "Approve" &&
        message.event.request_id != null
      ) {
        store.dispatch(
          approvalEventReceived(
            toApprovalRequest({
              request_id: message.event.request_id,
              details: message.event.step.content.details,
              expiration_ts: message.event.step.content.expiration_ts,
              answer: message.event.step.content.answer,
            }),
          ),
        );
      }
      break;
    case "MakerSubscribed":
      store.dispatch(makerSubscribed(message.event));
      break;
    case "MakerQuote":
      store.dispatch(makerQuoteReceived(message.event));
      break;
    case "PeerConnection":
      store.dispatch(connectionChangeReceived(message.event));
      if (message.event.change.type === "Connection") {
        store.dispatch(
          peerConnectionStatusReceived({
            peer_id: message.event.peer_id,
            status: message.event.change.content,
          }),
        );
      }
      if (message.event.change.type === "DialError") {
        store.dispatch(
          dialErrorReceived({
            peer_id: message.event.peer_id,
            error: message.event.change.content,
            at_ms: Date.now(),
          }),
        );
      }
      break;
    case "PeerRedialScheduled":
      store.dispatch(
        redialScheduledReceived({
          peer_id: message.event.peer_id,
          next_attempt_at_ms: Date.now() + message.event.next_dial_in_ms,
        }),
      );
      break;
    case "QuotesProgress":
      store.dispatch(quotesProgressReceived(message.event.peers));
      break;
    case "ResumableSwaps":
      store.dispatch(resumableSwapsReceived(message.event));
      break;
    case "PastSwaps":
      store.dispatch(pastSwapsReceived(message.event));
      break;
    case "WalletTransactions":
      store.dispatch(walletTransactionsReceived(message.event));
      break;
    case "SwapDrivers":
      store.dispatch(swapDriversReceived(message.event));
      break;
    case "SwapDriverTransition":
      store.dispatch(swapDriverTransitionReceived(message.event));
      if (
        message.event.transition.type === "Completed" ||
        message.event.transition.type === "Cancelled" ||
        message.event.transition.type === "Failed"
      ) {
        refreshResumableSwaps();
        refreshPastSwaps();
        refreshWalletTransactions();
      }
      break;
    case "WalletOperationStarted":
      store.dispatch(walletOperationStarted(message.event));
      break;
    case "WalletOperationFinished":
      store.dispatch(walletOperationFinished(message.event));
      break;
    case "BitcoinWalletStatus":
      store.dispatch(bitcoinWalletStatusReceived(message.event));
      refreshWalletTransactions();
      break;

    case "BitcoinLockAmountEstimate":
      store.dispatch(bitcoinLockEstimateReceived(message.event));
      break;

    case "LockBitcoinApproval":
      store.dispatch(approvalEventReceived(toApprovalRequest(message.event)));
      break;

    case "MemoryUsage":
      store.dispatch(memoryUsageReceived(message.event));
      break;

    case "MoneroScannerWorkload":
      store.dispatch(moneroScannerWorkloadReceived(message.event));
      break;

    case "ApolloStatus":
      store.dispatch(apolloStatusReceived(message.event));
      break;

    case "ApolloRecovered":
      refreshResumableSwaps();
      refreshPastSwaps();
      refreshWalletTransactions();
      requestAutoResume();
      break;

    case "SyncSummary": {
      store.dispatch(syncSummaryReceived(message.event));
      const applied = remotelyAppliedChanges(message.event);
      if (applied > remoteChangesSeen) {
        remoteChangesSeen = applied;
        refreshResumableSwaps();
        refreshPastSwaps();
        refreshWalletTransactions();
        requestAutoResume();
      }
      break;
    }

    case "WalletBackup": {
      const pending = backupQueries.get(message.event.query_id);
      if (pending == null) {
        engineDied({
          reason: "The engine returned an unknown wallet backup query",
        });
      } else {
        pending.result = message.event;
      }
      break;
    }

    case "SeedPhrase": {
      const pending = seedPhraseQueries.get(message.event.query_id);
      if (pending == null) {
        engineDied({
          reason: `The engine returned an unknown seed phrase query ${message.event.query_id}`,
        });
      } else {
        pending.seed = message.event.seed;
        if (pending.commandDone) {
          seedPhraseQueries.delete(message.event.query_id);
          pending.resolve(message.event.seed);
        }
      }
      break;
    }

    case "CommandDone": {
      const pending = outstanding.get(message.event.request_id);
      if (pending == null) {
        engineDied({
          reason: `The engine completed unknown request ${message.event.request_id}`,
        });
      } else {
        outstanding.delete(message.event.request_id);
        if (pending.command !== message.event.command) {
          pending.reject(
            new Error(
              `request ${message.event.request_id} sent ${pending.command} but completed as ${message.event.command}`,
            ),
          );
        } else if (message.event.error != null) {
          pending.reject(
            new EngineCommandError(
              message.event.error.message,
              message.event.error.kind,
            ),
          );
        } else {
          pending.resolve();
        }
      }
      break;
    }
    default:
      engineDied({
        reason: `The engine sent unknown channel ${String((message as { channelName: unknown }).channelName)}`,
      });
  }
}

function toApprovalRequest(approval: LockBitcoinApproval): ApprovalRequest {
  const request = {
    request_id: approval.request_id,
    request: { type: "LockBitcoin", content: approval.details },
  } as const;

  if (approval.answer == null) {
    return {
      ...request,
      request_status: {
        state: "Pending",
        content: { expiration_ts: approval.expiration_ts },
      },
    };
  }

  if (!approval.answer) {
    return { ...request, request_status: { state: "Rejected" } };
  }

  return {
    ...request,
    request_status: {
      state: "Resolved",
      content: { approve_input: true as unknown as object },
    },
  };
}

export function resolveApproval(
  requestId: string,
  accept: boolean,
): Promise<void> {
  const startFlow = Object.values(
    store.getState().browserSwaps.startFlows,
  ).find(
    ({ request }) =>
      request.request_id === requestId && request.step.type === "Approve",
  );
  if (startFlow != null) {
    return resolveSwapStart(requestId, {
      type: "Approval",
      content: accept,
    });
  }

  return sendCommand({
    cmd: "resolve_approval",
    args: { request_id: requestId, accept },
  });
}

export function resolveSetup(
  requestId: string,
  response: WalletSetupResponse,
): Promise<void> {
  return sendCommand({
    cmd: "resolve_setup",
    args: { request_id: requestId, response },
  });
}

export function cancelSwap(
  swapId: string,
  disableAutoResume: boolean,
): Promise<void> {
  return sendCommand({
    cmd: "cancel_swap",
    args: {
      swap_id: swapId,
      disable_auto_resume: disableAutoResume,
    },
  });
}

export function resumeSwap(swapId: string): Promise<void> {
  return sendCommand({
    cmd: "resume_swap",
    args: {
      swap_id: swapId,
      monero_nodes: configuredMoneroNodes(),
    },
  });
}

export function resolveSwapStart(
  requestId: string,
  response: SwapStartResponse,
): Promise<void> {
  return sendCommand({
    cmd: "resolve_swap_start",
    args: { request_id: requestId, response },
  });
}

export function resolveCaptcha(
  requestId: string,
  token?: string,
): Promise<void> {
  return sendCommand({
    cmd: "resolve_captcha",
    args: { request_id: requestId, token },
  });
}

export function solveCaptcha(maker: string[]): Promise<void> {
  return sendCommand({ cmd: "solve_captcha", args: { maker } });
}

function ensureEngineIsAlive(): void {
  const { lifecycle } = store.getState().browserTaker;
  if (lifecycle.phase === "dead") {
    throw new Error(`the engine has stopped: ${lifecycle.death.reason}`);
  }
}

export async function sendCommand(
  command: Command | WebsiteStartCommand,
): Promise<void> {
  if (uiClient !== null) {
    await delegate("sendCommand", [command]);
    return;
  }
  if (restarting)
    throw new Error(
      "The wallet engine is restarting; reopen the wallet to continue",
    );
  if (recoveryModeSnapshot() && RECOVERY_BLOCKED.includes(command.cmd))
    throw new Error(
      "The wallet engine is in recovery mode. Reopen the selected wallet before opening a wallet or a swap.",
    );
  if (
    usesExtension &&
    (command.cmd === "resume_swap" || command.cmd === "cancel_swap")
  ) {
    publishExtensionReviews(extensionReviews + 1);
    try {
      return await postCommand(command);
    } finally {
      publishExtensionReviews(extensionReviews - 1);
    }
  }
  if (command.cmd !== "solve_captcha" || usesExtension)
    return postCommand(command);

  store.dispatch(captchaRequested());
  try {
    await postCommand(command);
  } catch (error) {
    store.dispatch(
      captchaRequestSettled(
        error instanceof Error ? error.message : String(error),
      ),
    );
    throw error;
  }
}

let extensionReviews = 0;
const extensionReviewListeners = new Set<() => void>();
function publishExtensionReviews(count: number) {
  extensionReviews = count;
  for (const listener of extensionReviewListeners) listener();
}
export const extensionReviewsSnapshot = () => extensionReviews;
export function subscribeExtensionReviews(listener: () => void) {
  extensionReviewListeners.add(listener);
  return () => {
    extensionReviewListeners.delete(listener);
  };
}

const RECOVERY_BLOCKED: readonly CommandDiscriminant[] = [
  "setup_wallet",
  "resolve_setup",
  "start_swap",
  "resume_swap",
  "resume_all_swaps",
  "resolve_swap_start",
];

function answeredQuestion(
  command: Command | WebsiteStartCommand,
): string | null {
  switch (command.cmd) {
    case "resolve_swap_start":
    case "resolve_approval":
      return command.args.request_id;
    case "cancel_swap":
      return command.args.swap_id;
    default:
      return null;
  }
}

const answerSent = (id: string) =>
  [...outstanding.values()].some(({ answers }) => answers === id);

function promptQuestionState() {
  const { browserSwaps, browserTaker } = store.getState();
  return {
    review: websiteControlSnapshot(),
    start: websiteStartSnapshot(),
    swaps: browserSwaps,
    engineRunning: browserTaker.lifecycle.phase !== "dead",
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
      declineOffer: (requestId) => resolveApproval(requestId, false),
      cancelSetup: (swapId) => cancelSwap(swapId, true),
    },
    shown,
  );
}

function postCommand(command: Command | WebsiteStartCommand): Promise<void> {
  ensureEngineIsAlive();

  return new Promise((resolve, reject) => {
    const requestId = crypto.randomUUID();
    const request: CommandRequest = {
      request_id: requestId,
      command: command as Command,
    };
    outstanding.set(requestId, {
      command: command.cmd,
      answers: answeredQuestion(command),
      resolve,
      reject,
    });

    try {
      if (worker === null) throw new Error("This document has no engine");
      worker.postMessage(request);
    } catch (error) {
      outstanding.delete(requestId);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

export function getSeedPhrase(): Promise<string> {
  if (uiClient !== null)
    return delegate("getSeedPhrase", []) as Promise<string>;
  const queryId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const pending: PendingSeedPhrase = {
      commandDone: false,
      seed: null,
      resolve,
      reject,
    };
    seedPhraseQueries.set(queryId, pending);

    sendCommand({
      cmd: "get_seed_phrase",
      args: { query_id: queryId },
    }).then(
      () => {
        pending.commandDone = true;
        if (pending.seed != null) {
          seedPhraseQueries.delete(queryId);
          resolve(pending.seed);
        }
      },
      (error: unknown) => {
        seedPhraseQueries.delete(queryId);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

export async function exportWalletBackup(
  network: BitcoinNetwork,
  fingerprint: string,
): Promise<WalletBackupExport> {
  if (uiClient !== null)
    return (await delegate("exportWalletBackup", [
      network,
      fingerprint,
    ])) as WalletBackupExport;
  const queryId = crypto.randomUUID();
  const pending: PendingBackup = { result: null };
  backupQueries.set(queryId, pending);
  try {
    await sendCommand({
      cmd: "export_wallet_backup",
      args: { query_id: queryId, network, fingerprint },
    });
    if (pending.result == null) {
      throw new Error(
        "The engine completed the backup without returning an archive",
      );
    }
    return pending.result;
  } finally {
    backupQueries.delete(queryId);
  }
}

export function refreshResumableSwaps(): void {
  if (uiClient !== null) return delegateQuery("refreshResumableSwaps");
  if (store.getState().browserTaker.resumableSwapsStatus.type === "pending") {
    return;
  }

  const requestId = crypto.randomUUID();
  store.dispatch(resumableSwapsRequested(requestId));
  sendCommand({ cmd: "list_resumable_swaps" }).then(
    () => store.dispatch(resumableSwapsSucceeded(requestId)),
    (error: unknown) =>
      store.dispatch(
        resumableSwapsFailed({
          request_id: requestId,
          error: errorMessage(error),
        }),
      ),
  );
}

function requestPastSwapsPage(offset: number): void {
  if (store.getState().browserTaker.pastSwapsStatus.type === "pending") {
    return;
  }

  const requestId = crypto.randomUUID();
  store.dispatch(pastSwapsRequested(requestId));
  sendCommand({
    cmd: "list_past_swaps",
    args: { limit: PAST_SWAPS_PAGE_SIZE, offset },
  }).then(
    () => {
      store.dispatch(pastSwapsSucceeded(requestId));
      if (store.getState().browserTaker.pastSwapsStatus.type === "ready") {
        loadOlderPastSwaps();
      }
    },
    (error: unknown) =>
      store.dispatch(
        pastSwapsFailed({
          request_id: requestId,
          error: errorMessage(error),
        }),
      ),
  );
}

export function refreshPastSwaps(): void {
  if (uiClient !== null) return delegateQuery("refreshPastSwaps");
  if (store.getState().browserTaker.pastSwapsStatus.type === "pending") {
    return;
  }

  store.dispatch(pastSwapsReloaded());
  requestPastSwapsPage(0);
}

export function loadOlderPastSwaps(): void {
  if (uiClient !== null) return delegateQuery("loadOlderPastSwaps");
  const { pastSwapsNextOffset } = store.getState().browserTaker;
  if (pastSwapsNextOffset == null) {
    return;
  }

  requestPastSwapsPage(pastSwapsNextOffset);
}

let walletTransactionsStale = false;

export function refreshWalletTransactions(): void {
  if (usesExtension) return;
  if (uiClient !== null) return delegateQuery("refreshWalletTransactions");
  if (
    store.getState().browserTaker.walletTransactionsStatus.type === "pending"
  ) {
    walletTransactionsStale = true;
    return;
  }

  walletTransactionsStale = false;
  const requestId = crypto.randomUUID();
  store.dispatch(walletTransactionsRequested(requestId));
  sendCommand({ cmd: "list_wallet_transactions" })
    .then(
      () => store.dispatch(walletTransactionsSucceeded(requestId)),
      (error: unknown) =>
        store.dispatch(
          walletTransactionsFailed({
            request_id: requestId,
            error: errorMessage(error),
          }),
        ),
    )
    .finally(() => {
      if (walletTransactionsStale) refreshWalletTransactions();
    });
}

function sharedWebsiteQuery(
  start: () => void,
  status: () => EngineQueryStatus,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let started = false;
    const check = () => {
      if (!started) return;
      const result = status();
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
      return sharedWebsiteQuery(
        requestMemoryUsage,
        () => store.getState().browserTaker.memoryStatus,
      );
    case "monero_scanner_workload":
      return sharedWebsiteQuery(
        requestMoneroScannerWorkload,
        () => store.getState().browserTaker.moneroScannerWorkloadStatus,
      );
    case "sync_summary":
      return sharedWebsiteQuery(
        requestSyncSummary,
        () => store.getState().browserTaker.syncSummaryStatus,
      );
    case "list_swap_drivers":
      return sharedWebsiteQuery(
        requestSwapDrivers,
        () => store.getState().browserSwaps.driversStatus,
      );
    case "list_resumable_swaps":
      return sharedWebsiteQuery(
        refreshResumableSwaps,
        () => store.getState().browserTaker.resumableSwapsStatus,
      );
    case "list_past_swaps":
      if (command.args.offset === 0)
        return sharedWebsiteQuery(
          refreshPastSwaps,
          () => store.getState().browserTaker.pastSwapsStatus,
        );
      if (
        command.args.offset !==
        store.getState().browserTaker.pastSwapsNextOffset
      ) {
        throw new Error(
          "The swap history changed; reload it before requesting another page",
        );
      }
      return sharedWebsiteQuery(
        loadOlderPastSwaps,
        () => store.getState().browserTaker.pastSwapsStatus,
      );
    case "list_wallet_transactions":
      return sharedWebsiteQuery(
        refreshWalletTransactions,
        () => store.getState().browserTaker.walletTransactionsStatus,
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

export async function reloadEngine(): Promise<void> {
  if (extensionRole === "owner") return restartOwner(false);
  if (uiClient === null) {
    location.reload();
    return;
  }
  if (uiClient.connectionLost()) {
    await recoverBackground(() => location.reload());
    return;
  }
  await uiClient.reloadOwner("reloadEngine");
}

export async function restartInRecovery(): Promise<void> {
  if (uiClient !== null) {
    await uiClient.reloadOwner("restartInRecovery");
    return;
  }
  if (extensionRole !== "owner")
    throw new Error("Only the extension's background page restarts its engine");
  if (store.getState().browserTaker.lifecycle.phase !== "dead")
    throw new Error(
      "Recovery mode is only for a stopped engine; use Restart wallet engine",
    );
  if (restarting) throw new Error("The wallet engine is already restarting");
  restarting = true;
  try {
    await saveSettings();
    await extensionApi().storage.session.set({ [RECOVERY_STARTUP_KEY]: true });
  } catch (error) {
    restarting = false;
    throw error;
  }
  await reloadOwnerPage();
}

export async function closeWallet(): Promise<void> {
  if (uiClient !== null) {
    await uiClient.reloadOwner("closeWallet");
    return;
  }
  await restartOwner(true);
}

function cancelCaptcha(requestId: string): Promise<void> {
  return extensionCaptchas.submit(requestId);
}

let restarting = false;

let announceRestart: () => void = () => {};

async function restartOwner(clearWallet: boolean): Promise<void> {
  if (extensionRole !== "owner" || persistor === null)
    throw new Error("Only the extension's background page restarts its engine");
  if (restarting) throw new Error("The wallet engine is already restarting");
  const { activeWallet } = store.getState().browserTaker;
  restarting = true;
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
    restarting = false;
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

export const logSource: LogStore["observe"] = (listener) => {
  if (uiClient === null) return browserLogs.observe(listener);
  return uiClient.observeLogs((update) =>
    listener(
      "failure" in update ? { failure: new Error(update.failure) } : update,
    ),
  );
};

async function startWalletSetup(): Promise<void> {
  await storeHydrated;
  store.dispatch(moneroNodeSuggestionsLoaded(defaultMoneroNodes));
  const fingerprint = store.getState().browserTaker.activeWallet;
  const loaded = await new Promise<boolean>((resolve) => {
    const check = () => {
      const { lifecycle } = store.getState().browserTaker;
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
          const taker = store.getState().browserTaker;
          if (taker.lifecycle.phase === "dead" || taker.wallet !== null) {
            unsubscribe();
            return;
          }
          const request = taker.walletSetup;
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
        state.browserTaker.network,
        state.browserTaker.moneroLockConfirmations,
        state.browserTaker.onChainBackup,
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
    const { rpc, browserSwaps, browserTaker } = store.getState();
    const approvals = [
      ...Object.values(rpc.state.approvalRequests)
        .filter((approval) => approval.request_status.state === "Pending")
        .map((approval) => approval.request_id),
      ...Object.values(browserSwaps.startFlows)
        .filter((flow) => flow.request.step.type === "Approve")
        .map((flow) => flow.request.request_id),
    ];
    for (const id of approvals)
      if (id != null && !announced.has(id)) announce(id, focusPrompt);
    if (connectedWebsiteSnapshot().length > 0) return;
    for (const { request_id } of browserTaker.captchaChallenges)
      if (!announced.has(request_id)) announce(request_id, focusWallet);
  };
  store.subscribe(check);
  subscribeConnectedWebsites(check);
}

export function promptPending(): boolean {
  const { browserSwaps } = store.getState();
  return (
    websiteControlSnapshot() !== null ||
    websiteStartSnapshot() !== null ||
    selectStartBeforeLock(browserSwaps) ||
    selectFirstSwapSetupError(browserSwaps) !== null
  );
}

export async function startExtensionOwner({
  focusWallet,
  focusPrompt,
}: {
  focusWallet: () => Promise<unknown>;
  focusPrompt: () => Promise<unknown>;
}) {
  if (extensionRole !== "owner" || !(worker instanceof Worker))
    throw new Error("Only the extension's background page owns the engine");
  const session = extensionApi().storage.session;
  const recovering =
    (await session.get(RECOVERY_STARTUP_KEY))[RECOVERY_STARTUP_KEY] === true;
  if (recovering) {
    await session.remove(RECOVERY_STARTUP_KEY);
    recoveryModeReceived(true);
  }
  const [{ createExtensionEngineHost }, { installWalletUiHost }] =
    await Promise.all([
      import("./extensionEngineHost"),
      import("./walletUiHost"),
    ]);
  const websites = createExtensionEngineHost({
    worker,
    snapshot: () => extensionSnapshot(store.getState()),
    subscribe: store.subscribe,
    execute: executeWebsiteCommand,
    moneroNodes: configuredMoneroNodes,
    reportFailure: reportWebsiteFailure,
    focusPrompt,
    swapAddresses: () => {
      const { endpoints, network } = store.getState().browserTaker;
      const { moneroAddress, bitcoinRefundAddress } = endpoints[network];
      return {
        monero_receive_address: moneroAddress.trim(),
        bitcoin_refund_address: bitcoinRefundAddress?.trim() || undefined,
      };
    },
  });
  announceQuestions(focusWallet, focusPrompt);
  ({ announceRestart } = installWalletUiHost({
    store,
    extras: () => {
      const review = websiteControlSnapshot();
      const start = websiteStartSnapshot();
      return {
        websiteControl:
          review === null
            ? null
            : { id: review.id, origin: review.origin, command: review.command },
        websiteStart:
          start === null
            ? null
            : {
                id: start.id,
                origin: start.origin,
                lockSats: start.lockSats,
                step: start.step,
              },
        connectedSites: connectedSiteSnapshot(),
        websiteRequests: websiteRequestCount(),
        captchas: [...extensionCaptchas.snapshot().values()],
        crashes: browserCrashes.getSnapshot(),
        recovery: recoveryModeSnapshot(),
      };
    },
    subscribeExtras: (listener) => {
      const stops = [
        subscribeWebsiteControl(listener),
        subscribeWebsiteStart(listener),
        subscribeConnectedWebsites(listener),
        subscribeWebsiteRequests(listener),
        extensionCaptchas.subscribe(listener),
        browserCrashes.subscribe(listener),
        subscribeRecoveryMode(listener),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    },
    calls: {
      sendCommand,
      getSeedPhrase,
      exportWalletBackup,
      requestMemoryUsage,
      requestMoneroScannerWorkload,
      requestApolloStatus,
      requestBitcoinLockEstimate,
      requestSyncSummary,
      requestSwapDrivers,
      requestAutoResume,
      refreshResumableSwaps,
      refreshPastSwaps,
      loadOlderPastSwaps,
      refreshWalletTransactions,
      answerWebsiteControl,
      confirmWebsiteStart,
      closeWebsiteStart,
      cancelCaptcha,
      clearCrashes: () => browserCrashes.clear(),
      closeWallet,
      restartInRecovery,
      reloadEngine: () => restartOwner(false),
    },
    observeLogs: browserLogs.observe,
  }));

  if (!recovering)
    void startWalletSetup().catch((error: unknown) => {
      store.dispatch(walletSetupFailed(errorMessage(error)));
    });
  else store.dispatch(moneroNodeSuggestionsLoaded(defaultMoneroNodes));
  return {
    ...websites,
    attach: async (message: Parameters<typeof websites.attach>[0]) => {
      const attached = await websites.attach(message);
      const taker = store.getState().browserTaker;
      if (
        taker.wallet === null &&
        taker.activeWallet === null &&
        taker.walletSetup === null &&
        taker.activeWalletOperation !== WalletOperationKind.Setup
      )
        focusWallet().catch((error: unknown) => {
          console.error("Could not open the wallet for setup", error);
        });
      return attached;
    },
  };
}
