import { SwapDriverPhase, SwapSetupErrorKind } from "gui-shared/models";
import {
  EngineCommandError,
  parseSwapSetupErrorKind,
} from "@/protocol/swapSetupErrors";
import { store } from "@/state/store";
import { engineBusyError } from "./engineBusy";
import type { EngineDeath, EngineLoad } from "@/protocol/engineLifecycle";
import { parseEngineMessage } from "@/protocol/engineMessages";
import {
  clearSecretQueries,
  secretAnswerReceived,
  secretQuery,
} from "./engineSecretQueries";
import { createCrashStore } from "./engineCrashes";
import {
  autoResumeRequested,
  engineCrashesClearWanted,
  engineQueryWanted,
  olderPastSwapsWanted,
  startCrashListener,
  startEngineListeners,
} from "@/state/listeners";
import { isWidget } from "@/extension/platform/extensionRole";
import type { EngineConnection } from "./engineConnection";
import type { BrowserStorageDiagnostics } from "@/protocol/storageDiagnostics";
import type { WebsiteStartCommand } from "@/state/extensionProtocol";
import {
  type WidgetSnapshot,
  widgetBitcoinChanged,
  widgetSnapshotReceived,
  widgetWalletChanged,
} from "@/state/widgetSnapshot";
import { selectWidgetBitcoin, selectWidgetWallet } from "@/state/widgetSlice";
import {
  type ApprovalRequest,
  isPendingLockBitcoinApprovalEvent,
  type BitcoinLockAmountInput,
  BitcoinLockEstimatePurpose,
  type Command,
  type CommandRequest,
  type EngineEvent,
  type LockBitcoinApproval,
  type SwapStartResponse,
  WalletOperationKind,
  type WalletSetupResponse,
  type BitcoinNetwork,
} from "gui-shared/models";
import {
  approvalEventReceived,
  approvalRequestsReplaced,
  connectionChangeReceived,
  peerStateCleared,
  quotesProgressReceived,
} from "gui-shared/store";
import {
  browserWalletChanged,
  swapDriverQueryStopped,
  selectStartFlows,
  selectSwapDriver,
} from "@/state/swapsSlice";
import {
  engineDeathReceived,
  engineLoadChanged,
  extensionReconnected,
  engineCrashesChanged,
  selectEngineCrashes,
  selectEngineLifecycle,
  selectRecoveryMode,
} from "@/state/engineSlice";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";
import {
  selectActiveWalletOperation,
  selectWallet,
  selectWalletSetup,
  selectWalletStoreLost,
  automaticSetupAnswer,
  walletSetupAnswerResent,
  walletSetupFailed,
} from "@/state/walletSlice";
import { selectShownWithdrawStep } from "@/state/withdrawSlice";
import {
  selectMoneroNodes,
  walletSetupSent,
} from "@/state/browserSettingsSlice";
import { engineQueriesStopped } from "@/state/engineQueriesSlice";
import { engineEvent } from "@/protocol/engineEvent";
import { captchaRequested, captchaRequestSettled } from "@/state/captchaSlice";
import { bitcoinLockEstimateWanted } from "@/state/bitcoinLockSlice";

type CommandDiscriminant = Command["cmd"];

let connection: EngineConnection | null = null;

let crashStore: ReturnType<typeof createCrashStore> | null = null;

function installed(): EngineConnection {
  if (connection === null)
    throw new Error("This document has no engine connection");
  return connection;
}

export function installEngineConnection(next: EngineConnection): void {
  if (connection !== null)
    throw new Error("This document already has an engine connection");
  connection = next;
  if (next.kind === "delegate") return;

  startEngineListeners({ sendCommand, isWidget }, (error) =>
    connectionFailed(`A listener of the engine failed: ${errorMessage(error)}`),
  );
  const message = (data: string | EngineEvent) => {
    try {
      handleEngineMessage(data);
    } catch (error: unknown) {
      connectionFailed(
        `The engine message protocol failed: ${errorMessage(error)}`,
      );
    }
  };
  if (next.kind === "widget") return next.onMessage(message);

  const crashes = createCrashStore(() => window.localStorage, {
    get: () => selectEngineCrashes(store.getState()),
    set: (crashes) => store.dispatch(engineCrashesChanged(crashes)),
  });
  crashStore = crashes;
  startCrashListener(() => crashes.clear());
  next.onMessage({ message, failure: (reason) => engineDied({ reason }) });
}

function connectionFailed(reason: string): void {
  const engine = installed();
  if (engine.kind === "widget") engine.fail(reason);
  else engineDied({ reason });
}

export function clearCrashes(): void {
  store.dispatch(engineCrashesClearWanted());
}

function delegate(name: string, args: unknown[]): Promise<unknown> {
  const engine = installed();
  if (engine.kind !== "delegate")
    throw new Error("Only a wallet tab delegates engine calls");
  return engine.call(name, args);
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

let memoryTimer: ReturnType<typeof setInterval> | null = null;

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
  store.dispatch(engineQueryWanted("memoryUsage"));
}

export function requestApolloStatus(): void {
  store.dispatch(engineQueryWanted("apolloStatus"));
}

export function requestStorageDiagnostics(): void {
  store.dispatch(engineQueryWanted("storageDiagnostics"));
}

export async function readBrowserStorageDiagnostics(): Promise<BrowserStorageDiagnostics> {
  return (await delegate(
    "storageDiagnostics",
    [],
  )) as BrowserStorageDiagnostics;
}

export function requestBitcoinLockEstimate(
  purpose: BitcoinLockEstimatePurpose,
  input: BitcoinLockAmountInput,
): void {
  store.dispatch(bitcoinLockEstimateWanted({ purpose, input }));
}

export function requestSyncSummary(): void {
  store.dispatch(engineQueryWanted("syncSummary"));
}

export function requestSwapDrivers(): void {
  store.dispatch(engineQueryWanted("swapDrivers"));
}

function requestDiagnostics(): void {
  requestMemoryUsage();
  requestApolloStatus();
  requestSwapDrivers();
  if (selectWallet(store.getState()) != null) {
    requestSyncSummary();
    refreshResumableSwaps();
  }
}

export function requestAutoResume(): void {
  store.dispatch(autoResumeRequested());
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

let setupAnswerId: string | null = null;

let withdrawAnswerId: string | null = null;

let loadedWasmHash: string | null = null;

function engineDied(death: EngineDeath): void {
  const engine = installed();
  if (engine.kind !== "channel" || crashStore === null)
    throw new Error("Only the page that runs the engine records its crashes");
  if (selectEngineLifecycle(store.getState()).phase === "dead") {
    return;
  }

  crashStore.record({
    id: crypto.randomUUID(),
    occurredAt: new Date().toISOString(),
    network: BUILD_NETWORK,
    wasmHash: loadedWasmHash,
    expectedWasmHash: import.meta.env.VITE_ENGINE_WASM_HASH ?? null,
    userAgent: navigator.userAgent,
    detail: death.reason,
  });
  stopMemorySampling();

  const waiting = [...outstanding.values()];
  outstanding.clear();
  clearSecretQueries();

  for (const pending of waiting) {
    pending.reject(
      new Error(`the engine stopped before ${pending.command} finished`),
    );
  }
  engine.close();

  const queryError = `The engine stopped: ${death.reason}`;
  store.dispatch(swapDriverQueryStopped(queryError));
  store.dispatch(engineQueriesStopped(queryError));
  store.dispatch(engineDeathReceived(death));
}

const STORELESS_CHANNELS: ReadonlySet<EngineEvent["channelName"]> = new Set([
  "CliLog",
  "SeedPhrase",
  "WalletBackup",
]);

let extensionNeedsRefresh = true;
function handleEngineMessage(data: string | EngineEvent): void {
  const parsed =
    typeof data === "string"
      ? parseEngineMessage(data)
      : (data as unknown as Record<string, unknown>);
  if (isWidget && "widgetConnection" in parsed) {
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
    return;
  }
  if (isWidget && "widgetSnapshot" in parsed) {
    const snapshot = parsed.widgetSnapshot as WidgetSnapshot;
    if (extensionNeedsRefresh && snapshot.engine.phase !== "dead") {
      store.dispatch(extensionReconnected());
      extensionNeedsRefresh = false;
    }
    const { wallet, bitcoin } = snapshot.wallet;
    const previous = store.getState();
    if (wallet !== selectWidgetWallet(previous)) {
      store.dispatch(browserWalletChanged());
      store.dispatch(peerStateCleared());
      store.dispatch(widgetWalletChanged());
    }
    if (
      bitcoin !== null &&
      bitcoin.revision !== selectWidgetBitcoin(previous)?.revision
    )
      store.dispatch(widgetBitcoinChanged());
    store.dispatch(widgetSnapshotReceived(snapshot));
    return;
  }
  if (
    installed().kind === "channel" &&
    selectEngineLifecycle(store.getState()).phase === "dead"
  )
    return;
  const message = parsed as unknown as
    | EngineEvent
    | EngineLoadMessage
    | EngineWasmHashMessage
    | EngineDiedMessage
    | CommandRejectedMessage;

  if ("engineLoad" in message) {
    store.dispatch(engineLoadChanged({ phase: message.engineLoad.phase }));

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
      connectionFailed(
        `The engine rejected unknown request ${rejection.request_id}: ${rejection.error}`,
      );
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
    pending.reject(error);
    return;
  }

  if (!STORELESS_CHANNELS.has(message.channelName))
    store.dispatch(engineEvent(message));

  switch (message.channelName) {
    case "SwapProgress":
      break;

    case "CliLog":
      break;

    case "WalletReady":
      break;
    case "WalletSetup":
    case "CaptchaChallenge":
    case "CaptchaFinished":
    case "CaptchaRequestSettled":
    case "SwapStartProgress":
      break;
    case "SwapStart":
      if (
        message.event.step.type === "Approve" &&
        message.event.request_id != null
      ) {
        receiveApproval({
          request_id: message.event.request_id,
          details: message.event.step.content.details,
          expiration_ts: message.event.step.content.expiration_ts,
          answer: message.event.step.content.answer,
        });
      }
      break;
    case "MakerSubscribed":
    case "MakerQuote":
    case "PeerRedialScheduled":
      break;
    case "PeerConnection":
      store.dispatch(connectionChangeReceived(message.event));
      break;
    case "QuotesProgress":
      store.dispatch(quotesProgressReceived(message.event.peers));
      break;
    case "ResumableSwaps":
    case "PastSwaps":
    case "WalletTransactions":
      break;
    case "SwapDrivers":
      break;
    case "SwapDriverTransition":
      break;
    case "WalletOperationStarted":
    case "WalletOperationFinished":
      break;
    case "BitcoinWalletStatus":
      break;

    case "BitcoinLockAmountEstimate":
    case "BitcoinWithdraw":
      break;

    case "LockBitcoinApproval":
      receiveApproval(message.event);
      break;

    case "MemoryUsage":
    case "ApolloStatus":
    case "StorageDiagnostics":
      break;

    case "ApolloRecovered":
      break;

    case "SyncSummary":
      break;

    case "WalletBackup":
      if (
        !secretAnswerReceived(
          "WalletBackup",
          message.event.query_id,
          message.event,
        )
      )
        connectionFailed("The engine returned an unknown wallet backup query");
      break;

    case "SeedPhrase":
      if (
        !secretAnswerReceived(
          "SeedPhrase",
          message.event.query_id,
          message.event.seed,
        )
      )
        connectionFailed(
          `The engine returned an unknown seed phrase query ${message.event.query_id}`,
        );
      break;

    case "CommandDone": {
      const pending = outstanding.get(message.event.request_id);
      if (pending == null) {
        connectionFailed(
          `The engine completed unknown request ${message.event.request_id}`,
        );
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
          if (
            pending.answers !== null &&
            (pending.command === "resolve_swap_start" ||
              pending.command === "resolve_approval")
          ) {
            const offer =
              store.getState().rpc.state.approvalRequests[pending.answers];
            if (offer?.request_status.state === "Pending")
              acknowledged.add(offer);
          }
          pending.resolve();
        }
      }
      break;
    }
    default: {
      const unknown: never = message;
      connectionFailed(
        `The engine sent unknown channel ${String((unknown as { channelName: unknown }).channelName)}`,
      );
    }
  }
}

function receiveApproval(approval: LockBitcoinApproval): void {
  const { request_id, details, expiration_ts, answer } = approval;
  if (answer != null) {
    const requests = store.getState().rpc.state.approvalRequests;
    if (requests[request_id]) {
      store.dispatch(
        approvalRequestsReplaced(
          Object.values(requests).filter((r) => r.request_id !== request_id),
        ),
      );
    }
    return;
  }
  store.dispatch(
    approvalEventReceived({
      request_id,
      request: { type: "LockBitcoin", content: details },
      request_status: { state: "Pending", content: { expiration_ts } },
    }),
  );
}

export function resolveApproval(
  requestId: string,
  accept: boolean,
): Promise<void> {
  const startFlow = Object.values(selectStartFlows(store.getState())).find(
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

export async function restoreWalletBackup(
  requestId: string,
  file: File,
): Promise<void> {
  if (installed().kind === "delegate") {
    await delegate("restoreWalletBackup", [requestId, file]);
    return;
  }
  const archive = new Uint8Array(await file.arrayBuffer());
  return resolveSetup(requestId, {
    type: "Choice",
    content: { type: "Backup", content: { archive } },
  });
}

export function cancelSwap(
  swapId: string,
  disableAutoResume: boolean,
  runId?: string,
): Promise<void> {
  return sendCommand({
    cmd: "cancel_swap",
    args: {
      swap_id: swapId,
      disable_auto_resume: disableAutoResume,
      setup: false,
      ...(runId != null && { run_id: runId }),
    },
  });
}

const setupCancels = new Map<string, Promise<void>>();

export function cancelSetup(swapId: string): Promise<void> {
  let cancel = setupCancels.get(swapId);
  if (cancel === undefined) {
    cancel = sendCommand({
      cmd: "cancel_swap",
      args: { swap_id: swapId, disable_auto_resume: true, setup: true },
    }).finally(() => setupCancels.delete(swapId));
    setupCancels.set(swapId, cancel);
  }
  return cancel;
}

export async function suspendSwap(
  swapId: string,
  disableAutoResume: boolean,
  runId: string | null,
): Promise<void> {
  if (installed().kind === "delegate") {
    await delegate("suspendSwap", [swapId, disableAutoResume, runId]);
    return;
  }
  const driver = selectSwapDriver(store.getState(), swapId);
  if (
    driver?.phase == null ||
    driver.phase === SwapDriverPhase.Stopping ||
    (driver.runId ?? null) !== runId
  ) {
    throw new Error(
      "This swap is no longer running or has restarted. Check its status before trying again.",
    );
  }
  return cancelSwap(swapId, disableAutoResume, runId ?? undefined);
}

export async function wakeRetry(
  swapId: string,
  retryId: string | undefined,
): Promise<void> {
  if (!retryId) throw new Error("The current retry wait is unavailable");
  await sendCommand({
    cmd: "wake_retry",
    args: { swap_id: swapId, retry_id: retryId },
  });
}

export function resumeSwap(swapId: string): Promise<void> {
  return sendCommand({
    cmd: "resume_swap",
    args: {
      swap_id: swapId,
      monero_nodes: selectMoneroNodes(store.getState()),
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
  const lifecycle = selectEngineLifecycle(store.getState());
  if (lifecycle.phase === "dead") {
    throw new Error(`the engine has stopped: ${lifecycle.death.reason}`);
  }
}

export async function sendCommand(
  command: Command | WebsiteStartCommand,
): Promise<void> {
  if (installed().kind === "delegate") {
    await delegate("sendCommand", [command]);
    return;
  }
  if (restarting)
    throw new Error(
      "The wallet engine is restarting; reopen the wallet to continue",
    );
  if (
    selectRecoveryMode(store.getState()) &&
    RECOVERY_BLOCKED.includes(command.cmd)
  )
    throw new Error(
      "The wallet engine is in recovery mode. Reopen the selected wallet before opening a wallet or a swap.",
    );
  if (command.cmd === "resolve_setup") {
    ensureEngineIsAlive();
    const id = command.args.request_id;
    if (selectWalletSetup(store.getState())?.request_id !== id)
      throw new Error("This wallet setup step is no longer pending");
    if (setupAnswerId === id)
      throw new Error("An answer for this step has already been submitted");
    setupAnswerId = id;
    return postCommand(command).catch((error: unknown) => {
      if (setupAnswerId === id) setupAnswerId = null;
      throw error;
    });
  }
  if (command.cmd === "resolve_swap_start" || command.cmd === "resolve_approval") {
    const id = command.args.request_id;
    const offer = store.getState().rpc.state.approvalRequests[id];
    if (offer == null || !isPendingLockBitcoinApprovalEvent(offer))
      throw new Error("This offer is no longer pending");
    if (answerSent(id)) throw new Error("This offer is already being answered");
  }
  if (command.cmd === "resolve_withdraw") {
    const id = command.args.request_id;
    const step = selectShownWithdrawStep(store.getState());
    if (step?.type !== "Confirm" || step.content.request_id !== id)
      throw new Error("This transaction is no longer pending");
    if (withdrawAnswerId === id)
      throw new Error("This transaction is already being answered");
    withdrawAnswerId = id;
    return postCommand(command).catch((error: unknown) => {
      if (withdrawAnswerId === id) withdrawAnswerId = null;
      throw error;
    });
  }
  if (command.cmd === "setup_wallet") {
    const state = store.getState();
    if (selectWalletStoreLost(state))
      throw new Error("Cannot retry setup after wallet data loss");
    if (selectWallet(state) !== null)
      throw new Error("Close the open wallet before opening another");
    if (
      selectActiveWalletOperation(state) === WalletOperationKind.Setup ||
      [...outstanding.values()].some(({ command }) => command === "setup_wallet")
    )
      throw new Error(
        "Wallet setup was already in progress. This retry was skipped.",
      );
    store.dispatch(walletSetupSent(command.args));
  }
  if (command.cmd !== "solve_captcha" || isWidget) return postCommand(command);

  if (store.getState().captcha.captchaRequest.type === "pending")
    throw new Error("A CAPTCHA request is already in progress");

  const makerPeer = command.args.maker[0]?.split("/p2p/").at(-1);
  if (!makerPeer) throw new Error("The CAPTCHA request names no maker");
  store.dispatch(captchaRequested(makerPeer));
  try {
    await postCommand(command);
  } catch (error) {
    store.dispatch(
      captchaRequestSettled({
        makerPeer,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    throw error;
  }
}

const RECOVERY_BLOCKED: readonly CommandDiscriminant[] = [
  "setup_wallet",
  "resolve_setup",
  "start_swap",
  "resume_swap",
  "wake_retry",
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

const acknowledged = new WeakSet<ApprovalRequest>();

export function answerSent(id: string): boolean {
  const offer = store.getState().rpc.state.approvalRequests[id];
  return (
    acknowledged.has(offer) ||
    [...outstanding.values()].some(({ answers }) => answers === id)
  );
}

function postCommand(command: Command | WebsiteStartCommand): Promise<void> {
  return new Promise((resolve, reject) => {
    ensureEngineIsAlive();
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
      const engine = installed();
      if (engine.kind === "delegate")
        throw new Error("This document has no engine");
      engine.send(request);
    } catch (error) {
      outstanding.delete(requestId);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

export async function getSeedPhrase(fingerprint: string): Promise<string> {
  if (installed().kind === "delegate")
    return (await delegate("getSeedPhrase", [fingerprint])) as string;
  return secretQuery(
    "SeedPhrase",
    (query_id) => ({
      cmd: "get_seed_phrase",
      args: { query_id, fingerprint },
    }),
    sendCommand,
  );
}

export async function getSetupSeed(requestId: string): Promise<string> {
  if (installed().kind === "delegate")
    return (await delegate("getSetupSeed", [requestId])) as string;
  return secretQuery(
    "SeedPhrase",
    (query_id) => ({
      cmd: "get_setup_seed",
      args: { query_id, request_id: requestId },
    }),
    sendCommand,
  );
}

export async function exportWalletBackup(
  network: BitcoinNetwork,
  fingerprint: string,
): Promise<File> {
  if (installed().kind === "delegate")
    return (await delegate("exportWalletBackup", [
      network,
      fingerprint,
    ])) as File;
  const { filename, archive } = await secretQuery(
    "WalletBackup",
    (query_id) => ({
      cmd: "export_wallet_backup",
      args: { query_id, network, fingerprint },
    }),
    sendCommand,
  );
  return new File([archive], filename, { type: "application/zip" });
}

export function refreshResumableSwaps(): void {
  store.dispatch(engineQueryWanted("resumableSwaps"));
}

export function refreshPastSwaps(): void {
  store.dispatch(engineQueryWanted("pastSwaps"));
}

export function loadOlderPastSwaps(): void {
  store.dispatch(olderPastSwapsWanted());
}

export function refreshWalletTransactions(): void {
  store.dispatch(engineQueryWanted("walletTransactions"));
}

export async function reloadEngine(): Promise<void> {
  const engine = installed();
  if (engine.kind === "channel") {
    location.reload();
    return;
  }
  if (engine.kind === "widget")
    throw new Error("A widget does not restart the engine");
  await engine.reloadEngine();
}

export async function restartInRecovery(): Promise<void> {
  const engine = installed();
  if (engine.kind !== "delegate")
    throw new Error("Only the extension's background page restarts its engine");
  await engine.restartOwner("restartInRecovery");
}

export async function closeWallet(): Promise<void> {
  const engine = installed();
  if (engine.kind !== "delegate")
    throw new Error("Only the extension's background page restarts its engine");
  await engine.restartOwner("closeWallet");
}

export async function startAfterStoreLoss(): Promise<void> {
  const engine = installed();
  if (engine.kind !== "delegate")
    throw new Error("Only a wallet tab replaces a lost wallet store");
  await engine.restartOwner("startAfterStoreLoss");
}

export async function retryWalletSetup(): Promise<void> {
  await delegate("retryWalletSetup", []);
}

export async function confirmWebsiteStart(id: string): Promise<void> {
  await delegate("confirmWebsiteStart", [id]);
}

export async function backWebsiteStart(id: string): Promise<void> {
  await delegate("backWebsiteStart", [id]);
}

export async function closeWebsiteStart(id: string): Promise<void> {
  await delegate("closeWebsiteStart", [id]);
}

export async function openWaitingStep(): Promise<void> {
  await delegate("openWallet", []);
}

export async function cancelCaptcha(requestId: string): Promise<void> {
  await delegate("cancelCaptcha", [requestId]);
}

let restarting = false;

export function beginEngineRestart(): void {
  if (restarting) throw new Error("The wallet engine is already restarting");
  restarting = true;
}

export function cancelEngineRestart(): void {
  restarting = false;
  const state = store.getState();
  if (selectEngineLifecycle(state).phase === "dead") return;
  const request = selectWalletSetup(state);
  if (request == null || setupAnswerId === request.request_id) return;
  const response = automaticSetupAnswer(request);
  if (response === null) return;
  store.dispatch(walletSetupAnswerResent());
  sendCommand({
    cmd: "resolve_setup",
    args: { request_id: request.request_id, response },
  }).catch((error: unknown) => {
    store.dispatch(walletSetupFailed(errorMessage(error)));
  });
}
