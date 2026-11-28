import { deploymentMaker } from "./siteMaker";
import { createSelector, createSlice, PayloadAction } from "@reduxjs/toolkit";
import defaultMoneroNodes from "../../default-monero-nodes.json";
import defaultEsploraUrls from "../../default-esplora-urls.json";
import {
  type BidQuote,
  type BitcoinLockAmountEstimate,
  BitcoinLockEstimatePurpose,
  BitcoinNetwork,
  type BitcoinWalletStatus,
  type Command,
  type ApolloStatus,
  type CaptchaChallenge,
  type CaptchaFinished,
  ConnectionStatus,
  type MemoryUsage,
  type MoneroScannerWorkloadStatus,
  type PastSwap,
  type PastSwapsPage,
  type ResumableSwap,
  type SyncSummary,
  type WalletOperationCompletion,
  WalletOperationKind,
  type WalletOperationOutcome,
  type WalletOperationStarted,
  type WalletReady,
  type UnreadablePastSwap,
  type WalletSetupRequest,
  type WalletTransaction,
  WalletSetupRoute,
} from "gui-shared/models";
import type {
  EngineDeath,
  EngineLifecycle,
  EngineLoad,
} from "./engineLifecycle";
import {
  engineQueryFailed,
  engineQueryResponseReceived,
  engineQuerySucceeded,
  failedEngineQuery,
  type EngineQueryStatus,
  idleEngineQuery,
} from "./engineQuery";
import { endpointUrls } from "./endpoints";
import {
  SWAP_TUTORIAL_POSTPONE_MS,
  type SwapTutorialRecord,
} from "./swapTutorial";

export interface NetworkEndpoints {
  esploraUrl: string;
  moneroNode: string;
  moneroAddress: string;
  bitcoinRefundAddress?: string;
}

export const MONERO_LOCK_CONFIRMATION_CHOICES = [3, 5, 7, 10] as const;

export type MoneroLockConfirmations =
  (typeof MONERO_LOCK_CONFIRMATION_CHOICES)[number];

type WalletOnly = "monero_receive_address" | "states";
export type PagePastSwap = Omit<PastSwap, WalletOnly> &
  Partial<Pick<PastSwap, WalletOnly>>;

export type PagePastSwapRow =
  | { type: "Readable"; content: PagePastSwap }
  | { type: "Unreadable"; content: UnreadablePastSwap };

export interface BrowserTakerState {

  network: BitcoinNetwork;
  endpoints: Record<BitcoinNetwork, NetworkEndpoints>;
  syncServers: Record<BitcoinNetwork, string>;
  moneroLockConfirmations: MoneroLockConfirmations;
  onChainBackup: boolean;
  preferredSwapSite: string | null;
  bitcoinAmountInput: string;
  selectedBitcoinLockAmount: BitcoinLockAmountEstimate | null;
  bitcoinLockEstimates: Partial<
    Record<BitcoinLockEstimatePurpose, BitcoinLockAmountEstimate>
  >;
  bitcoinLockEstimateStatus: Record<
    BitcoinLockEstimatePurpose,
    EngineQueryStatus
  >;

  moneroNodeSuggestions: Record<BitcoinNetwork, string[]>;
  walletSetup: WalletSetupRequest | null;
  walletSetupInProgress: boolean;
  captchaChallenges: BrowserCaptchaChallenge[];
  captchaOtherMethodsRunning: string[];
  captchaError: string | null;
  captchaRequest: CaptchaRequest;
  captchaAside: CaptchaAside | null;
  resumableSwaps: ResumableSwap[];
  resumableSwapsStatus: EngineQueryStatus;
  pastSwaps: PagePastSwapRow[];
  pastSwapsStatus: EngineQueryStatus;
  pastSwapsNextOffset: number | undefined;
  walletTransactions: WalletTransaction[];
  walletTransactionsStatus: EngineQueryStatus;
  extensionDetected: boolean;
  wallet: (Omit<WalletReady, "mnemonic"> & { mnemonic?: string }) | null;
  activeWallet: string | null;
  bitcoin: BitcoinWalletStatus | null;
  lastKnownBalance: { address: string; sats: number } | null;
  swapTutorial: SwapTutorialRecord;
  makerSubscription: MakerSubscription | null;
  nextRedialAttemptAtMs: Record<string, number>;
  lastDialErrors: Record<string, { error: string; at_ms: number }>;
  quotes: Record<string, BidQuote>;
  memory: MemorySample[];
  memoryStatus: EngineQueryStatus;
  moneroScannerWorkload: MoneroScannerWorkloadStatus | null;
  moneroScannerWorkloadStatus: EngineQueryStatus;
  apolloStatus: ApolloStatus | null;
  apolloStatusStatus: EngineQueryStatus;
  syncSummary: SyncSummary | null;
  syncSummaryStatus: EngineQueryStatus;
  walletOperations: Partial<
    Record<WalletOperationKind, WalletOperationOutcome>
  >;
  activeWalletOperation: WalletOperationKind | null;
  lifecycle: EngineLifecycle;
  walletSetupError: string | null;
}

export type CaptchaRequest =
  { type: "idle" } | { type: "pending" } | { type: "failed"; error: string };

export interface CaptchaAside {
  request_id: string;
  starts: string[];
}

export interface BrowserCaptchaChallenge extends Omit<
  CaptchaChallenge,
  "other_methods_running"
> {
  received_at_ms: number;
}

export interface MemorySample {
  at: number;
  bytes: number;
}

export type MakerSubscription =
  | { type: "requested"; maker: string; request_id: string }
  | { type: "failed"; maker: string; error: string }
  | { type: "subscribed"; maker: string; peer_id: string };

function bitcoinLockEstimateStatuses(): Record<
  BitcoinLockEstimatePurpose,
  EngineQueryStatus
> {
  return {
    [BitcoinLockEstimatePurpose.Entered]: idleEngineQuery(),
    [BitcoinLockEstimatePurpose.Min]: idleEngineQuery(),
    [BitcoinLockEstimatePurpose.Max]: idleEngineQuery(),
    [BitcoinLockEstimatePurpose.Quarter]: idleEngineQuery(),
    [BitcoinLockEstimatePurpose.Half]: idleEngineQuery(),
    [BitcoinLockEstimatePurpose.ThreeQuarters]: idleEngineQuery(),
  };
}

export const MEMORY_SAMPLES = 100;

export function makerQuoteUrl(network: BitcoinNetwork): string | undefined {
  return deploymentMaker(network).quoteUrl;
}

export function makerDialAddresses(network: BitcoinNetwork): string[] {
  const maker = deploymentMaker(network);
  return maker.addresses ?? [maker.address];
}

const initialState: BrowserTakerState = {
  network:
    import.meta.env.VITE_NETWORK === "mainnet"
      ? BitcoinNetwork.Mainnet
      : BitcoinNetwork.Testnet,
  endpoints: {
    [BitcoinNetwork.Mainnet]: {
      esploraUrl: defaultEsploraUrls.mainnet.join("\n"),
      moneroNode: defaultMoneroNodes.mainnet.join("\n"),
      moneroAddress: "",
    },
    [BitcoinNetwork.Testnet]: {
      esploraUrl: defaultEsploraUrls.testnet.join("\n"),
      moneroNode: defaultMoneroNodes.stagenet.join("\n"),
      moneroAddress:
        "56cVMbRA3y2bKQ8YsKetfxe1Jz4KK5oARc3djhuujd8LXXZ4obbokjaDxEMKH7DpApMb1Zu4NMBPA3iy7Wa1JpwMD6BKsFq",
    },
  },
  syncServers: {
    [BitcoinNetwork.Mainnet]:
      import.meta.env.VITE_MAINNET_SYNC_SERVER_URLS?.trim() ?? "",
    [BitcoinNetwork.Testnet]:
      import.meta.env.VITE_TESTNET_SYNC_SERVER_URLS?.trim() ?? "",
  },
  moneroLockConfirmations: 5,
  onChainBackup: true,
  preferredSwapSite: null,
  bitcoinAmountInput: "",
  selectedBitcoinLockAmount: null,
  bitcoinLockEstimates: {},
  bitcoinLockEstimateStatus: bitcoinLockEstimateStatuses(),
  moneroNodeSuggestions: {
    [BitcoinNetwork.Mainnet]: [],
    [BitcoinNetwork.Testnet]: [],
  },
  walletSetup: null,
  walletSetupInProgress: false,
  captchaChallenges: [],
  captchaOtherMethodsRunning: [],
  captchaError: null,
  captchaRequest: { type: "idle" },
  captchaAside: null,
  resumableSwaps: [],
  resumableSwapsStatus: idleEngineQuery(),
  pastSwaps: [],
  pastSwapsStatus: idleEngineQuery(),
  pastSwapsNextOffset: 0,
  walletTransactions: [],
  walletTransactionsStatus: idleEngineQuery(),
  extensionDetected: false,
  wallet: null,
  activeWallet: null,
  bitcoin: null,
  lastKnownBalance: null,
  swapTutorial: { status: "pending" },
  makerSubscription: null,
  nextRedialAttemptAtMs: {},
  lastDialErrors: {},
  quotes: {},
  memory: [],
  memoryStatus: idleEngineQuery(),
  moneroScannerWorkload: null,
  moneroScannerWorkloadStatus: idleEngineQuery(),
  apolloStatus: null,
  apolloStatusStatus: idleEngineQuery(),
  syncSummary: null,
  syncSummaryStatus: idleEngineQuery(),
  walletOperations: {},
  activeWalletOperation: null,
  lifecycle: { phase: "downloading", loaded: 0, total: null },
  walletSetupError: null,
};

export const PERSISTED_BROWSER_TAKER_FIELDS = [
  "endpoints",
  "syncServers",
  "lastKnownBalance",
  "swapTutorial",
  "moneroLockConfirmations",
  "onChainBackup",
  "preferredSwapSite",
  "activeWallet",
] as const satisfies readonly (keyof BrowserTakerState)[];

export const selectEndpoints = createSelector(
  [
    (state: { browserTaker: BrowserTakerState }) =>
      state.browserTaker.endpoints[state.browserTaker.network],
    (state: { browserTaker: BrowserTakerState }) => state.browserTaker.network,
  ],
  (endpoints, network) => ({
    ...endpoints,
    maker: deploymentMaker(network).address,
  }),
);

export function setupWalletCommand(
  esploraUrl: string,
  syncServers: string,
  network: BitcoinNetwork,
  moneroLockConfirmations: MoneroLockConfirmations,
  onChainBackup: boolean,
  rememberedWallet: string | null,
): Command {
  return {
    cmd: "setup_wallet",
    args: {
      esplora_urls: endpointUrls(esploraUrl),
      sync_servers: endpointUrls(syncServers),
      network,
      monero_double_spend_safe_confirmations: moneroLockConfirmations,
      enable_apollo: onChainBackup,
      ...(rememberedWallet === null
        ? {}
        : { remembered_wallet: rememberedWallet }),
    },
  };
}

export function selectSyncServers(state: {
  browserTaker: BrowserTakerState;
}): string {
  return state.browserTaker.syncServers[state.browserTaker.network];
}

const browserTakerSlice = createSlice({
  name: "browserTaker",
  initialState,
  reducers: {
    extensionDetected(slice) {
      slice.extensionDetected = true;
    },
    setPreferredSwapSite(slice, action: PayloadAction<string>) {
      slice.preferredSwapSite = action.payload;
    },
    resetSettings(slice) {
      const defaults = initialState.endpoints[slice.network];
      const endpoints = slice.endpoints[slice.network];
      endpoints.esploraUrl = defaults.esploraUrl;
      endpoints.moneroNode = defaults.moneroNode;
      slice.syncServers[slice.network] =
        initialState.syncServers[slice.network];
      slice.moneroLockConfirmations = initialState.moneroLockConfirmations;
      slice.onChainBackup = initialState.onChainBackup;
    },
    setEsploraUrl(slice, action: PayloadAction<string>) {
      slice.endpoints[slice.network].esploraUrl = action.payload;
    },
    setSyncServers(slice, action: PayloadAction<string>) {
      slice.syncServers[slice.network] = action.payload;
    },
    setMoneroLockConfirmations(
      slice,
      action: PayloadAction<MoneroLockConfirmations>,
    ) {
      slice.moneroLockConfirmations = action.payload;
    },
    setMoneroNode(slice, action: PayloadAction<string>) {
      slice.endpoints[slice.network].moneroNode = action.payload;
    },
    setOnChainBackup(slice, action: PayloadAction<boolean>) {
      slice.onChainBackup = action.payload;
    },
    setMoneroAddress(slice, action: PayloadAction<string>) {
      slice.endpoints[slice.network].moneroAddress = action.payload.replace(
        /\s/g,
        "",
      );
    },
    setBitcoinRefundAddress(slice, action: PayloadAction<string>) {
      slice.endpoints[slice.network].bitcoinRefundAddress =
        action.payload.replace(/\s/g, "");
    },
    setBitcoinAmountInput(slice, action: PayloadAction<string>) {
      slice.bitcoinAmountInput = action.payload;
      slice.selectedBitcoinLockAmount = null;
    },
    bitcoinQuickAmountSelected(
      slice,
      action: PayloadAction<{
        input: string;
        estimate: BitcoinLockAmountEstimate;
      }>,
    ) {
      slice.bitcoinAmountInput = action.payload.input;
      slice.selectedBitcoinLockAmount = action.payload.estimate;
    },
    swapTutorialPostponed(slice, action: PayloadAction<{ nowMs: number }>) {
      slice.swapTutorial = {
        status: "postponed",
        showAfterMs: action.payload.nowMs + SWAP_TUTORIAL_POSTPONE_MS,
      };
    },
    swapTutorialFinished(slice) {
      slice.swapTutorial = { status: "finished" };
    },
    bitcoinLockEstimateRequested(
      slice,
      action: PayloadAction<{
        purpose: BitcoinLockEstimatePurpose;
        request_id: string;
      }>,
    ) {
      slice.bitcoinLockEstimateStatus[action.payload.purpose] = {
        type: "pending",
        request_id: action.payload.request_id,
        response_received: false,
      };
      delete slice.bitcoinLockEstimates[action.payload.purpose];
    },
    bitcoinLockEstimateReceived(
      slice,
      action: PayloadAction<BitcoinLockAmountEstimate>,
    ) {
      const status = slice.bitcoinLockEstimateStatus[action.payload.purpose];
      if (
        status.type !== "pending" ||
        status.request_id !== action.payload.query_id
      ) {
        return;
      }

      slice.bitcoinLockEstimates[action.payload.purpose] = action.payload;
      slice.bitcoinLockEstimateStatus[action.payload.purpose] =
        engineQueryResponseReceived(status);
    },
    bitcoinLockEstimateSucceeded(
      slice,
      action: PayloadAction<{
        purpose: BitcoinLockEstimatePurpose;
        request_id: string;
      }>,
    ) {
      slice.bitcoinLockEstimateStatus[action.payload.purpose] =
        engineQuerySucceeded(
          slice.bitcoinLockEstimateStatus[action.payload.purpose],
          action.payload.request_id,
          "The engine completed the Bitcoin amount query without returning an estimate",
        );
    },
    bitcoinLockEstimateFailed(
      slice,
      action: PayloadAction<{
        purpose: BitcoinLockEstimatePurpose;
        request_id: string;
        error: string;
      }>,
    ) {
      slice.bitcoinLockEstimateStatus[action.payload.purpose] =
        engineQueryFailed(
          slice.bitcoinLockEstimateStatus[action.payload.purpose],
          action.payload,
        );
    },
    moneroNodeSuggestionsLoaded(
      slice,
      action: PayloadAction<typeof defaultMoneroNodes>,
    ) {
      const endpoints = slice.endpoints[slice.network];
      slice.moneroNodeSuggestions = {
        [BitcoinNetwork.Mainnet]: action.payload.mainnet,
        [BitcoinNetwork.Testnet]: action.payload.stagenet,
      };
      if (endpoints.moneroNode !== "") {
        return;
      }

      const [firstSuggestion] = slice.moneroNodeSuggestions[slice.network];
      if (firstSuggestion != null) {
        endpoints.moneroNode = firstSuggestion;
      }
    },
    walletSetupStepReceived(slice, action: PayloadAction<WalletSetupRequest>) {
      const request = action.payload;

      if (!request.answered) {
        slice.walletSetup = request;
        slice.walletSetupInProgress = false;
        slice.walletSetupError = null;
        return;
      }

      if (slice.walletSetup?.request_id === request.request_id) {
        slice.walletSetup = null;
        slice.walletSetupInProgress =
          request.step.type === "BackupSeed" ||
          (request.step.type === "SeedDetails" &&
            request.step.content.route !== WalletSetupRoute.New);
      }
    },
    captchaChallengeReceived(
      slice,
      action: PayloadAction<CaptchaChallenge & { received_at_ms: number }>,
    ) {
      const { other_methods_running, ...challenge } = action.payload;
      slice.captchaOtherMethodsRunning =
        slice.captchaOtherMethodsRunning.filter(
          (id) => id !== challenge.request_id,
        );
      if (other_methods_running)
        slice.captchaOtherMethodsRunning.push(challenge.request_id);
      const index = slice.captchaChallenges.findIndex(
        (existing) => existing.request_id === challenge.request_id,
      );
      if (index >= 0) {
        slice.captchaChallenges[index] = {
          ...challenge,
          received_at_ms: slice.captchaChallenges[index].received_at_ms,
        };
        return;
      }
      slice.captchaChallenges.push(challenge);
      slice.captchaError = null;
    },
    captchaRequested(slice) {
      slice.captchaRequest = { type: "pending" };
    },
    captchaRequestSettled(slice, action: PayloadAction<string | null>) {
      if (action.payload != null) {
        slice.captchaRequest = { type: "failed", error: action.payload };
        return;
      }
      slice.captchaRequest = { type: "idle" };
    },
    captchaSetAside(slice, action: PayloadAction<CaptchaAside>) {
      slice.captchaAside = action.payload;
    },
    captchaReopened(slice) {
      slice.captchaAside = null;
    },
    captchaFinished(slice, action: PayloadAction<CaptchaFinished>) {
      const finished = slice.captchaChallenges.find(
        (challenge) => challenge.request_id === action.payload.request_id,
      );
      slice.captchaChallenges = slice.captchaChallenges.filter(
        (challenge) => challenge.request_id !== action.payload.request_id,
      );
      slice.captchaOtherMethodsRunning =
        slice.captchaOtherMethodsRunning.filter(
          (id) => id !== action.payload.request_id,
        );
      if (finished == null || action.payload.resolution.type === "Cancelled") {
        return;
      }
      if (action.payload.resolution.type === "Verified") {
        slice.captchaError = null;
        slice.captchaAside = null;
        return;
      }
      slice.captchaError = action.payload.resolution.content;
    },
    resumableSwapsReceived(slice, action: PayloadAction<ResumableSwap[]>) {
      slice.resumableSwaps = action.payload;
      slice.resumableSwapsStatus = engineQueryResponseReceived(
        slice.resumableSwapsStatus,
      );
    },
    resumableSwapsRequested(slice, action: PayloadAction<string>) {
      slice.resumableSwapsStatus = {
        type: "pending",
        request_id: action.payload,
        response_received: false,
      };
    },
    resumableSwapsSucceeded(slice, action: PayloadAction<string>) {
      slice.resumableSwapsStatus = engineQuerySucceeded(
        slice.resumableSwapsStatus,
        action.payload,
        "The engine completed the resumable-swap query without returning a list",
      );
    },
    resumableSwapsFailed(
      slice,
      action: PayloadAction<{ request_id: string; error: string }>,
    ) {
      slice.resumableSwapsStatus = engineQueryFailed(
        slice.resumableSwapsStatus,
        action.payload,
      );
    },
    pastSwapsReceived(slice, action: PayloadAction<PastSwapsPage>) {
      const page = action.payload;
      if (page.offset === 0) {
        slice.pastSwaps = page.swaps;
      } else {
        slice.pastSwaps.push(...page.swaps);
      }
      slice.pastSwapsNextOffset = page.next_offset;
      slice.pastSwapsStatus = engineQueryResponseReceived(
        slice.pastSwapsStatus,
      );
    },
    pastSwapsRequested(slice, action: PayloadAction<string>) {
      slice.pastSwapsStatus = {
        type: "pending",
        request_id: action.payload,
        response_received: false,
      };
    },
    pastSwapsSucceeded(slice, action: PayloadAction<string>) {
      slice.pastSwapsStatus = engineQuerySucceeded(
        slice.pastSwapsStatus,
        action.payload,
        "The engine completed the past-swap query without returning a page",
      );
    },
    pastSwapsFailed(
      slice,
      action: PayloadAction<{ request_id: string; error: string }>,
    ) {
      slice.pastSwapsStatus = engineQueryFailed(
        slice.pastSwapsStatus,
        action.payload,
      );
    },
    pastSwapsReloaded(slice) {
      slice.pastSwaps = [];
      slice.pastSwapsNextOffset = 0;
      slice.pastSwapsStatus = idleEngineQuery();
    },
    walletTransactionsReceived(
      slice,
      action: PayloadAction<WalletTransaction[]>,
    ) {
      slice.walletTransactions = action.payload;
      slice.walletTransactionsStatus = engineQueryResponseReceived(
        slice.walletTransactionsStatus,
      );
    },
    walletTransactionsRequested(slice, action: PayloadAction<string>) {
      slice.walletTransactionsStatus = {
        type: "pending",
        request_id: action.payload,
        response_received: false,
      };
    },
    walletTransactionsSucceeded(slice, action: PayloadAction<string>) {
      slice.walletTransactionsStatus = engineQuerySucceeded(
        slice.walletTransactionsStatus,
        action.payload,
        "The engine completed the wallet-transaction query without returning a list",
      );
    },
    walletTransactionsFailed(
      slice,
      action: PayloadAction<{ request_id: string; error: string }>,
    ) {
      slice.walletTransactionsStatus = engineQueryFailed(
        slice.walletTransactionsStatus,
        action.payload,
      );
    },
    walletReady(
      slice,
      action: PayloadAction<NonNullable<BrowserTakerState["wallet"]>>,
    ) {
      slice.wallet = action.payload;
      slice.activeWallet = action.payload.fingerprint;
      slice.bitcoin = null;
      slice.walletSetup = null;
      slice.walletSetupInProgress = false;
      slice.walletSetupError = null;
      slice.resumableSwaps = [];
      slice.resumableSwapsStatus = idleEngineQuery();
      slice.pastSwaps = [];
      slice.pastSwapsStatus = idleEngineQuery();
      slice.pastSwapsNextOffset = 0;
      slice.walletTransactions = [];
      slice.walletTransactionsStatus = idleEngineQuery();
      slice.makerSubscription = null;
      slice.nextRedialAttemptAtMs = {};
      slice.lastDialErrors = {};
      slice.quotes = {};
      slice.syncSummary = null;
      slice.syncSummaryStatus = idleEngineQuery();
      slice.apolloStatus = null;
      slice.apolloStatusStatus = idleEngineQuery();
      slice.walletOperations = {};
      slice.selectedBitcoinLockAmount = null;
      slice.bitcoinLockEstimates = {};
      slice.bitcoinLockEstimateStatus = bitcoinLockEstimateStatuses();
    },
    bitcoinWalletStatusReceived(
      slice,
      action: PayloadAction<BitcoinWalletStatus>,
    ) {
      slice.bitcoin = action.payload;
      if (slice.wallet != null) {
        slice.lastKnownBalance = {
          address: slice.wallet.address,
          sats: action.payload.confirmed_sats + action.payload.pending_sats,
        };
      }
      slice.selectedBitcoinLockAmount = null;
      slice.bitcoinLockEstimates = {};
      slice.bitcoinLockEstimateStatus = bitcoinLockEstimateStatuses();
    },
    makerSubscriptionRequested(
      slice,
      action: PayloadAction<{ maker: string; request_id: string }>,
    ) {
      slice.makerSubscription = { type: "requested", ...action.payload };
      slice.captchaError = null;
    },
    makerSubscriptionFailed(
      slice,
      action: PayloadAction<{
        maker: string;
        request_id: string;
        error: string;
      }>,
    ) {
      const subscription = slice.makerSubscription;
      if (
        subscription?.type !== "requested" ||
        subscription.request_id !== action.payload.request_id ||
        subscription.maker !== action.payload.maker
      ) {
        return;
      }

      slice.makerSubscription = {
        type: "failed",
        maker: action.payload.maker,
        error: action.payload.error,
      };
    },
    makerSubscriptionCommandCompleted(
      slice,
      action: PayloadAction<{ maker: string; request_id: string }>,
    ) {
      const subscription = slice.makerSubscription;
      if (
        subscription?.type !== "requested" ||
        subscription.request_id !== action.payload.request_id ||
        subscription.maker !== action.payload.maker
      ) {
        return;
      }

      slice.makerSubscription = {
        type: "failed",
        maker: action.payload.maker,
        error:
          "The engine completed the request without identifying the maker peer",
      };
    },
    makerSubscriptionRetryRequested(slice) {
      slice.makerSubscription = null;
      slice.captchaError = null;
    },
    makerSubscribed(
      slice,
      action: PayloadAction<{ maker: string; peer_id: string }>,
    ) {
      const selectedMaker = deploymentMaker(slice.network).address;
      if (selectedMaker !== action.payload.maker) {
        return;
      }

      slice.makerSubscription = { type: "subscribed", ...action.payload };
    },
    makerQuoteReceived(
      slice,
      action: PayloadAction<{ peer_id: string; quote: BidQuote }>,
    ) {
      slice.quotes[action.payload.peer_id] = action.payload.quote;
    },
    redialScheduledReceived(
      slice,
      action: PayloadAction<{ peer_id: string; next_attempt_at_ms: number }>,
    ) {
      const { peer_id, next_attempt_at_ms } = action.payload;
      slice.nextRedialAttemptAtMs[peer_id] = next_attempt_at_ms;
    },
    dialErrorReceived(
      slice,
      action: PayloadAction<{ peer_id: string; error: string; at_ms: number }>,
    ) {
      const { peer_id, error, at_ms } = action.payload;
      slice.lastDialErrors[peer_id] = { error, at_ms };
    },
    peerConnectionStatusReceived(
      slice,
      action: PayloadAction<{ peer_id: string; status: ConnectionStatus }>,
    ) {
      if (action.payload.status !== ConnectionStatus.Disconnected) {
        delete slice.nextRedialAttemptAtMs[action.payload.peer_id];
      }
      if (
        action.payload.status === ConnectionStatus.Connected &&
        action.payload.peer_id ===
          deploymentMaker(slice.network).address.split("/p2p/").at(-1)
      ) {
        slice.captchaError = null;
      }
    },
    memoryUsageReceived(slice, action: PayloadAction<MemoryUsage>) {
      slice.memory.push({ at: Date.now(), bytes: action.payload.bytes });

      if (slice.memory.length > MEMORY_SAMPLES) {
        slice.memory.splice(0, slice.memory.length - MEMORY_SAMPLES);
      }
      slice.memoryStatus = engineQueryResponseReceived(slice.memoryStatus);
    },
    memoryUsageRequested(slice, action: PayloadAction<string>) {
      slice.memoryStatus = {
        type: "pending",
        request_id: action.payload,
        response_received: false,
      };
    },
    memoryUsageSucceeded(slice, action: PayloadAction<string>) {
      slice.memoryStatus = engineQuerySucceeded(
        slice.memoryStatus,
        action.payload,
        "The engine completed the memory query without returning a sample",
      );
    },
    memoryUsageFailed(
      slice,
      action: PayloadAction<{ request_id: string; error: string }>,
    ) {
      slice.memoryStatus = engineQueryFailed(
        slice.memoryStatus,
        action.payload,
      );
    },
    moneroScannerWorkloadReceived(
      slice,
      action: PayloadAction<MoneroScannerWorkloadStatus>,
    ) {
      slice.moneroScannerWorkload = action.payload;
      slice.moneroScannerWorkloadStatus = engineQueryResponseReceived(
        slice.moneroScannerWorkloadStatus,
      );
    },
    moneroScannerWorkloadRequested(slice, action: PayloadAction<string>) {
      slice.moneroScannerWorkloadStatus = {
        type: "pending",
        request_id: action.payload,
        response_received: false,
      };
    },
    moneroScannerWorkloadSucceeded(slice, action: PayloadAction<string>) {
      slice.moneroScannerWorkloadStatus = engineQuerySucceeded(
        slice.moneroScannerWorkloadStatus,
        action.payload,
        "The engine completed the scanner query without returning a workload",
      );
    },
    moneroScannerWorkloadFailed(
      slice,
      action: PayloadAction<{ request_id: string; error: string }>,
    ) {
      slice.moneroScannerWorkloadStatus = engineQueryFailed(
        slice.moneroScannerWorkloadStatus,
        action.payload,
      );
    },
    apolloStatusReceived(slice, action: PayloadAction<ApolloStatus>) {
      slice.apolloStatus = action.payload;
      slice.apolloStatusStatus = engineQueryResponseReceived(
        slice.apolloStatusStatus,
      );
    },
    apolloStatusRequested(slice, action: PayloadAction<string>) {
      slice.apolloStatusStatus = {
        type: "pending",
        request_id: action.payload,
        response_received: false,
      };
    },
    apolloStatusSucceeded(slice, action: PayloadAction<string>) {
      slice.apolloStatusStatus = engineQuerySucceeded(
        slice.apolloStatusStatus,
        action.payload,
        "The engine completed the backup query without returning a status",
      );
    },
    apolloStatusFailed(
      slice,
      action: PayloadAction<{ request_id: string; error: string }>,
    ) {
      slice.apolloStatusStatus = engineQueryFailed(
        slice.apolloStatusStatus,
        action.payload,
      );
    },
    syncSummaryReceived(slice, action: PayloadAction<SyncSummary>) {
      slice.syncSummary = action.payload;
      slice.syncSummaryStatus = engineQueryResponseReceived(
        slice.syncSummaryStatus,
      );
    },
    syncSummaryRequested(slice, action: PayloadAction<string>) {
      slice.syncSummaryStatus = {
        type: "pending",
        request_id: action.payload,
        response_received: false,
      };
    },
    syncSummarySucceeded(slice, action: PayloadAction<string>) {
      slice.syncSummaryStatus = engineQuerySucceeded(
        slice.syncSummaryStatus,
        action.payload,
        "The engine completed the synchronization query without returning a summary",
      );
    },
    syncSummaryFailed(
      slice,
      action: PayloadAction<{ request_id: string; error: string }>,
    ) {
      slice.syncSummaryStatus = engineQueryFailed(
        slice.syncSummaryStatus,
        action.payload,
      );
    },
    extensionReconnected(slice) {
      slice.makerSubscription = null;
      slice.bitcoinLockEstimates = {};
      slice.bitcoinLockEstimateStatus = bitcoinLockEstimateStatuses();
      slice.selectedBitcoinLockAmount = null;
      slice.captchaChallenges = [];
      slice.captchaOtherMethodsRunning = [];
      slice.captchaError = null;
      slice.captchaAside = null;
    },
    engineQueriesStopped(slice, action: PayloadAction<string>) {
      slice.resumableSwapsStatus = failedEngineQuery(action.payload);
      slice.pastSwapsStatus = failedEngineQuery(action.payload);
      slice.walletTransactionsStatus = failedEngineQuery(action.payload);
      slice.memoryStatus = failedEngineQuery(action.payload);
      slice.moneroScannerWorkloadStatus = failedEngineQuery(action.payload);
      slice.apolloStatusStatus = failedEngineQuery(action.payload);
      slice.syncSummaryStatus = failedEngineQuery(action.payload);
      for (const purpose of Object.values(BitcoinLockEstimatePurpose)) {
        slice.bitcoinLockEstimateStatus[purpose] = failedEngineQuery(
          action.payload,
        );
      }
    },
    walletOperationStarted(
      slice,
      action: PayloadAction<WalletOperationStarted>,
    ) {
      const { operation } = action.payload;
      slice.activeWalletOperation = operation;
      delete slice.walletOperations[operation];
      if (operation === WalletOperationKind.Sync) {
        delete slice.walletOperations[WalletOperationKind.Setup];
      }
    },
    walletOperationFinished(
      slice,
      action: PayloadAction<WalletOperationCompletion>,
    ) {
      const { operation, outcome } = action.payload;
      if (slice.activeWalletOperation === operation) {
        slice.activeWalletOperation = null;
      }
      slice.walletOperations[operation] = outcome;
      if (
        operation === WalletOperationKind.Sync &&
        outcome.type === "Completed"
      ) {
        slice.walletSetupError = null;
        return;
      }
      if (operation !== WalletOperationKind.Setup) {
        return;
      }

      slice.walletSetup = null;
      slice.walletSetupInProgress = false;
      if (outcome.type === "Failed") {
        if (slice.wallet != null) {
          slice.walletSetupError = null;
          return;
        }
        slice.walletSetupError = outcome.content.error;
        return;
      }
      slice.walletSetupError = null;
    },
    engineLoadChanged(slice, action: PayloadAction<EngineLoad>) {
      if (slice.lifecycle.phase === "dead") return;
      slice.lifecycle = action.payload;
    },
    walletSetupFailed(slice, action: PayloadAction<string>) {
      slice.walletSetupInProgress = false;
      slice.walletSetupError = action.payload;
    },
    activeWalletCleared(slice) {
      slice.activeWallet = null;
    },
    activeWalletKept(slice, action: PayloadAction<string>) {
      slice.activeWallet = action.payload;
    },
    activeWalletMissing(slice, action: PayloadAction<string>) {
      slice.activeWallet = null;
      slice.walletSetupError = action.payload;
    },
    engineDeathReceived(slice, action: PayloadAction<EngineDeath>) {
      slice.walletSetupInProgress = false;
      slice.activeWalletOperation = null;
      if (slice.lifecycle.phase !== "dead") {
        slice.lifecycle = {
          phase: "dead",
          death: action.payload,
          wasReady: slice.lifecycle.phase === "ready",
        };
      }
      slice.captchaChallenges = [];
      slice.captchaOtherMethodsRunning = [];
      slice.captchaRequest = { type: "idle" };
      slice.captchaAside = null;
    },
  },
});

export const {
  extensionDetected,
  extensionReconnected,
  resetSettings,
  setPreferredSwapSite,
  setEsploraUrl,
  setSyncServers,
  setMoneroLockConfirmations,
  setOnChainBackup,
  setMoneroNode,
  setMoneroAddress,
  setBitcoinRefundAddress,
  setBitcoinAmountInput,
  bitcoinQuickAmountSelected,
  swapTutorialPostponed,
  swapTutorialFinished,
  bitcoinLockEstimateRequested,
  bitcoinLockEstimateReceived,
  bitcoinLockEstimateSucceeded,
  bitcoinLockEstimateFailed,
  moneroNodeSuggestionsLoaded,
  walletSetupStepReceived,
  captchaChallengeReceived,
  captchaRequested,
  captchaRequestSettled,
  captchaSetAside,
  captchaReopened,
  captchaFinished,
  resumableSwapsReceived,
  resumableSwapsRequested,
  resumableSwapsSucceeded,
  resumableSwapsFailed,
  pastSwapsReceived,
  pastSwapsRequested,
  pastSwapsSucceeded,
  pastSwapsFailed,
  pastSwapsReloaded,
  walletTransactionsReceived,
  walletTransactionsRequested,
  walletTransactionsSucceeded,
  walletTransactionsFailed,
  walletReady,
  bitcoinWalletStatusReceived,
  makerSubscriptionRequested,
  makerSubscriptionFailed,
  makerSubscriptionCommandCompleted,
  makerSubscriptionRetryRequested,
  makerSubscribed,
  makerQuoteReceived,
  redialScheduledReceived,
  dialErrorReceived,
  peerConnectionStatusReceived,
  memoryUsageReceived,
  memoryUsageRequested,
  memoryUsageSucceeded,
  memoryUsageFailed,
  moneroScannerWorkloadReceived,
  apolloStatusReceived,
  apolloStatusRequested,
  apolloStatusSucceeded,
  apolloStatusFailed,
  moneroScannerWorkloadRequested,
  moneroScannerWorkloadSucceeded,
  moneroScannerWorkloadFailed,
  syncSummaryReceived,
  syncSummaryRequested,
  syncSummarySucceeded,
  syncSummaryFailed,
  engineQueriesStopped,
  walletOperationStarted,
  walletOperationFinished,
  engineLoadChanged,
  walletSetupFailed,
  activeWalletCleared,
  activeWalletKept,
  activeWalletMissing,
  engineDeathReceived,
} = browserTakerSlice.actions;

export default browserTakerSlice.reducer;
