import { createSlice, PayloadAction } from "@reduxjs/toolkit";
import defaultMoneroNodes from "../../default-monero-nodes.json";
import {
  type BidQuote,
  type BitcoinLockAmountEstimate,
  BitcoinLockEstimatePurpose,
  BitcoinNetwork,
  type BitcoinWalletStatus,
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
  type WalletSetupRequest,
  WalletSetupRoute,
} from "gui-shared/models";
import type { EngineDeath, EngineLoad } from "./engine";
import {
  engineQueryFailed,
  engineQueryResponseReceived,
  engineQuerySucceeded,
  failedEngineQuery,
  type EngineQueryStatus,
  idleEngineQuery,
} from "./engineQuery";
import {
  type EndpointKind,
  type EndpointProbe,
  endpointProbeKey,
} from "./endpoints";
import {
  SWAP_TUTORIAL_POSTPONE_MS,
  type SwapTutorialRecord,
} from "./swapTutorial";

export interface NetworkEndpoints {
  maker: string;
  esploraUrl: string;
  moneroNode: string;
  moneroAddress: string;
  bitcoinRefundAddress?: string;
}

export const MONERO_LOCK_CONFIRMATION_CHOICES = [3, 5, 7, 10] as const;

export type MoneroLockConfirmations =
  (typeof MONERO_LOCK_CONFIRMATION_CHOICES)[number];

export interface BrowserTakerState {

  network: BitcoinNetwork;
  endpoints: Record<BitcoinNetwork, NetworkEndpoints>;
  syncServers: Record<BitcoinNetwork, string>;
  moneroLockConfirmations: MoneroLockConfirmations;
  endpointProbes: Record<string, EndpointProbe>;
  bitcoinAmountInput: string;
  selectedBitcoinLockAmount: BitcoinLockAmountEstimate | null;
  bitcoinDepositTarget: number | null;
  bitcoinLockEstimates: Partial<
    Record<BitcoinLockEstimatePurpose, BitcoinLockAmountEstimate>
  >;
  bitcoinLockEstimateStatus: Record<
    BitcoinLockEstimatePurpose,
    EngineQueryStatus
  >;

  moneroNodeSuggestions: string[];
  walletSetup: WalletSetupRequest | null;
  walletSetupInProgress: boolean;
  captchaChallenges: BrowserCaptchaChallenge[];
  captchaError: string | null;
  captchaAvailable: boolean;
  captchaRequest: CaptchaRequest;
  resumableSwaps: ResumableSwap[];
  resumableSwapsStatus: EngineQueryStatus;
  pastSwaps: PastSwap[];
  pastSwapsStatus: EngineQueryStatus;
  pastSwapsNextOffset: number | undefined;
  wallet: WalletReady | null;
  bitcoin: BitcoinWalletStatus | null;
  lastKnownBalance: { address: string; sats: number } | null;
  swapTutorial: SwapTutorialRecord;
  makerSubscription: MakerSubscription | null;
  nextRedialAttemptAtMs: Record<string, number>;
  quotes: Record<string, BidQuote>;
  memory: MemorySample[];
  memoryStatus: EngineQueryStatus;
  moneroScannerWorkload: MoneroScannerWorkloadStatus | null;
  moneroScannerWorkloadStatus: EngineQueryStatus;
  syncSummary: SyncSummary | null;
  syncSummaryStatus: EngineQueryStatus;
  walletOperations: Partial<
    Record<WalletOperationKind, WalletOperationOutcome>
  >;
  activeWalletOperation: WalletOperationKind | null;
  load: EngineLoad;
  died: EngineDeath | null;
  walletSetupError: string | null;
}

export type CaptchaRequest =
  { type: "idle" } | { type: "pending" } | { type: "failed"; error: string };

export interface BrowserCaptchaChallenge extends CaptchaChallenge {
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

export interface KnownMaker {
  label: string;
  address: string;
  addresses?: string[];
  quoteUrl?: string;
}

export function makerQuoteUrl(
  network: BitcoinNetwork,
  selectedAddress: string,
): string | undefined {
  return KNOWN_MAKERS[network].find(
    (maker) => maker.address === selectedAddress,
  )?.quoteUrl;
}

export function makerDialAddresses(
  network: BitcoinNetwork,
  selectedAddress: string,
): string[] {
  const known = KNOWN_MAKERS[network].find(
    (maker) => maker.address === selectedAddress,
  );
  return known?.addresses ?? [selectedAddress];
}

export const KNOWN_MAKERS: Record<BitcoinNetwork, KnownMaker[]> = {
  [BitcoinNetwork.Mainnet]: [
    {
      label: "MyExchange",
      address:
        "/dns4/p2p.myexchange.cash/tcp/443/x-parity-wss/%2Fcaptcha-protected/p2p/12D3KooWGxRNSCR5bfpoBARLJJRqpqzYeFZdrP8mmrsEZwEQy4nV",
      quoteUrl: "https://p2p.myexchange.cash/quote",
    },
    {
      label: "0xHaha",
      address:
        "/dns4/swap.0xhaha.com/tcp/443/wss/p2p/12D3KooWR7p9R73VEBRPYtWa17Nvm95unfSbSjZPZ9oZJm8ui7v4",
    },
    {
      label: "MikaSwap",
      address:
        "/dns4/relay.mikaswap.com/tcp/443/wss/p2p/12D3KooWJPgHZHL7v4GWvNkv5SuGA9ToBiACwetFrmtLPJysiZF5",
    },
    {
      label: "xmr.pub",
      address:
        "/dns4/swap.xmr.pub/tcp/443/wss/p2p/12D3KooWDKas8eZDQVKhCuPRHoinmkwPbq4y7Bo4uZwDiWVHVou4",
    },
    {
      label: "WhaleSwap",
      address:
        "/dns4/whaleswap.club/tcp/443/wss/p2p/12D3KooWNTqfRudnVnTrScS5urcoq5gGbjKfJWXTWzymW4FpfPkL",
    },
  ],
  [BitcoinNetwork.Testnet]: [
    {
      label: "eigenwallet testnet ASB",
      address:
        "/dns4/hermes.eigenwallet.org/tcp/443/x-parity-wss/%2Fcaptcha-protected/p2p/12D3KooWGAWDhDe68B89EScNMAR8XNzVSt8uMMWn8pwse6T2U68K",
      quoteUrl: "https://hermes.eigenwallet.org/quote",
    },
  ],
};

const initialState: BrowserTakerState = {
  network:
    import.meta.env.VITE_NETWORK === "mainnet"
      ? BitcoinNetwork.Mainnet
      : BitcoinNetwork.Testnet,
  endpoints: {
    [BitcoinNetwork.Mainnet]: {
      maker:
        import.meta.env.VITE_MAKER_ADDRESS ??
        KNOWN_MAKERS[BitcoinNetwork.Mainnet][0].address,
      esploraUrl: [
        "https://blockstream.info/api",
        "https://mempool.space/api",
        "https://mempool.ninja/api",
        "https://mempool.va1.mempool.space/api",
        "https://mempool.tk7.mempool.space/api",
      ].join("\n"),
      moneroNode: defaultMoneroNodes.join("\n"),
      moneroAddress: "",
    },
    [BitcoinNetwork.Testnet]: {
      maker:
        import.meta.env.VITE_MAKER_ADDRESS ??
        KNOWN_MAKERS[BitcoinNetwork.Testnet][0].address,
      esploraUrl: [
        "https://blockstream.info/testnet/api",
        "https://mempool.space/testnet/api",
        "https://mempool.ninja/testnet/api",
        "https://mempool.va1.mempool.space/testnet/api",
        "https://mempool.tk7.mempool.space/testnet/api",
      ].join("\n"),
      moneroNode: "https://testnet-services.invalid/monero",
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
  endpointProbes: {},
  bitcoinAmountInput: "",
  selectedBitcoinLockAmount: null,
  bitcoinDepositTarget: null,
  bitcoinLockEstimates: {},
  bitcoinLockEstimateStatus: bitcoinLockEstimateStatuses(),
  moneroNodeSuggestions: [],
  walletSetup: null,
  walletSetupInProgress: false,
  captchaChallenges: [],
  captchaError: null,
  captchaAvailable: false,
  captchaRequest: { type: "idle" },
  resumableSwaps: [],
  resumableSwapsStatus: idleEngineQuery(),
  pastSwaps: [],
  pastSwapsStatus: idleEngineQuery(),
  pastSwapsNextOffset: 0,
  wallet: null,
  bitcoin: null,
  lastKnownBalance: null,
  swapTutorial: { status: "pending" },
  makerSubscription: null,
  nextRedialAttemptAtMs: {},
  quotes: {},
  memory: [],
  memoryStatus: idleEngineQuery(),
  moneroScannerWorkload: null,
  moneroScannerWorkloadStatus: idleEngineQuery(),
  syncSummary: null,
  syncSummaryStatus: idleEngineQuery(),
  walletOperations: {},
  activeWalletOperation: null,
  load: { phase: "downloading", loaded: 0, total: null },
  died: null,
  walletSetupError: null,
};

export const PERSISTED_BROWSER_TAKER_FIELDS = [
  "endpoints",
  "syncServers",
  "lastKnownBalance",
  "swapTutorial",
  "moneroLockConfirmations",
] as const satisfies readonly (keyof BrowserTakerState)[];

export function selectEndpoints(state: {
  browserTaker: BrowserTakerState;
}): NetworkEndpoints {
  return state.browserTaker.endpoints[state.browserTaker.network];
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
    setMaker(slice, action: PayloadAction<string>) {
      if (slice.endpoints[slice.network].maker === action.payload) {
        return;
      }

      slice.endpoints[slice.network].maker = action.payload;
      slice.makerSubscription = null;
      slice.captchaChallenges = [];
      slice.captchaAvailable = false;
      slice.captchaRequest = { type: "idle" };
      slice.captchaError = null;
    },
    resetSettings(slice) {
      const defaults = initialState.endpoints[slice.network];
      const endpoints = slice.endpoints[slice.network];
      if (endpoints.maker !== defaults.maker) {
        slice.makerSubscription = null;
        slice.captchaChallenges = [];
        slice.captchaAvailable = false;
        slice.captchaRequest = { type: "idle" };
        slice.captchaError = null;
      }
      endpoints.maker = defaults.maker;
      endpoints.esploraUrl = defaults.esploraUrl;
      endpoints.moneroNode = defaults.moneroNode;
      slice.syncServers[slice.network] =
        initialState.syncServers[slice.network];
      slice.moneroLockConfirmations = initialState.moneroLockConfirmations;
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
    endpointProbeStarted(
      slice,
      action: PayloadAction<{ kind: EndpointKind; url: string }>,
    ) {
      const { kind, url } = action.payload;
      slice.endpointProbes[endpointProbeKey(kind, url)] = { type: "checking" };
    },
    endpointProbeFinished(
      slice,
      action: PayloadAction<{
        kind: EndpointKind;
        url: string;
        error: string | null;
      }>,
    ) {
      const { kind, url, error } = action.payload;
      slice.endpointProbes[endpointProbeKey(kind, url)] =
        error == null ? { type: "reachable" } : { type: "unreachable", error };
    },
    setMoneroNode(slice, action: PayloadAction<string>) {
      slice.endpoints[slice.network].moneroNode = action.payload;
    },
    setMoneroAddress(slice, action: PayloadAction<string>) {
      slice.endpoints[slice.network].moneroAddress = action.payload;
    },
    setBitcoinRefundAddress(slice, action: PayloadAction<string>) {
      slice.endpoints[slice.network].bitcoinRefundAddress = action.payload;
    },
    setBitcoinAmountInput(slice, action: PayloadAction<string>) {
      slice.bitcoinAmountInput = action.payload;
      slice.selectedBitcoinLockAmount = null;
      slice.bitcoinDepositTarget = null;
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
      slice.bitcoinDepositTarget = null;
    },
    bitcoinDepositTargeted(slice, action: PayloadAction<number>) {
      slice.bitcoinDepositTarget = action.payload;
    },
    bitcoinDepositLeft(slice) {
      slice.bitcoinDepositTarget = null;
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
    moneroNodeSuggestionsLoaded(slice, action: PayloadAction<string[]>) {
      const endpoints = slice.endpoints[slice.network];
      slice.moneroNodeSuggestions = action.payload;
      if (endpoints.moneroNode !== "") {
        return;
      }

      const [firstSuggestion] = action.payload;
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
      action: PayloadAction<BrowserCaptchaChallenge>,
    ) {
      const index = slice.captchaChallenges.findIndex(
        (challenge) => challenge.request_id === action.payload.request_id,
      );
      if (index >= 0) {
        slice.captchaChallenges[index] = action.payload;
        return;
      }
      slice.captchaChallenges.push(action.payload);
      slice.captchaError = null;
    },
    captchaAvailableReceived(slice, action: PayloadAction<string>) {
      if (
        slice.makerSubscription?.type !== "subscribed" ||
        slice.makerSubscription.peer_id !== action.payload
      ) {
        return;
      }
      slice.captchaAvailable = true;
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
      slice.captchaAvailable = false;
    },
    captchaFinished(slice, action: PayloadAction<CaptchaFinished>) {
      const finished = slice.captchaChallenges.find(
        (challenge) => challenge.request_id === action.payload.request_id,
      );
      slice.captchaChallenges = slice.captchaChallenges.filter(
        (challenge) => challenge.request_id !== action.payload.request_id,
      );
      if (action.payload.error == null) {
        slice.captchaAvailable = false;
      }
      if (finished != null && !finished.required) {
        return;
      }
      slice.captchaError = action.payload.error ?? null;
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
    walletReady(slice, action: PayloadAction<WalletReady>) {
      slice.wallet = action.payload;
      slice.bitcoin = null;
      slice.walletSetup = null;
      slice.walletSetupInProgress = false;
      slice.walletSetupError = null;
      slice.resumableSwaps = [];
      slice.resumableSwapsStatus = idleEngineQuery();
      slice.pastSwaps = [];
      slice.pastSwapsStatus = idleEngineQuery();
      slice.pastSwapsNextOffset = 0;
      slice.makerSubscription = null;
      slice.nextRedialAttemptAtMs = {};
      slice.quotes = {};
      slice.syncSummary = null;
      slice.syncSummaryStatus = idleEngineQuery();
      slice.walletOperations = {};
      slice.selectedBitcoinLockAmount = null;
      slice.bitcoinDepositTarget = null;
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
      const selectedMaker = slice.endpoints[slice.network].maker.trim();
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
    peerConnectionStatusReceived(
      slice,
      action: PayloadAction<{ peer_id: string; status: ConnectionStatus }>,
    ) {
      if (action.payload.status !== ConnectionStatus.Disconnected) {
        delete slice.nextRedialAttemptAtMs[action.payload.peer_id];
      }
      if (
        action.payload.status === ConnectionStatus.Connected &&
        slice.makerSubscription?.type === "subscribed" &&
        slice.makerSubscription.peer_id === action.payload.peer_id
      ) {
        slice.captchaAvailable = false;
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
    engineQueriesStopped(slice, action: PayloadAction<string>) {
      slice.resumableSwapsStatus = failedEngineQuery(action.payload);
      slice.pastSwapsStatus = failedEngineQuery(action.payload);
      slice.memoryStatus = failedEngineQuery(action.payload);
      slice.moneroScannerWorkloadStatus = failedEngineQuery(action.payload);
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
      slice.load = action.payload;
    },
    walletSetupFailed(slice, action: PayloadAction<string>) {
      slice.walletSetupInProgress = false;
      slice.walletSetupError = action.payload;
    },
    engineDeathReceived(slice, action: PayloadAction<EngineDeath>) {
      slice.walletSetupInProgress = false;
      slice.activeWalletOperation = null;
      slice.died = slice.died ?? action.payload;
      slice.captchaChallenges = [];
      slice.captchaAvailable = false;
      slice.captchaRequest = { type: "idle" };
    },
  },
});

export const {
  setMaker,
  resetSettings,
  setEsploraUrl,
  setSyncServers,
  setMoneroLockConfirmations,
  endpointProbeStarted,
  endpointProbeFinished,
  setMoneroNode,
  setMoneroAddress,
  setBitcoinRefundAddress,
  setBitcoinAmountInput,
  bitcoinQuickAmountSelected,
  bitcoinDepositTargeted,
  bitcoinDepositLeft,
  swapTutorialPostponed,
  swapTutorialFinished,
  bitcoinLockEstimateRequested,
  bitcoinLockEstimateReceived,
  bitcoinLockEstimateSucceeded,
  bitcoinLockEstimateFailed,
  moneroNodeSuggestionsLoaded,
  walletSetupStepReceived,
  captchaChallengeReceived,
  captchaAvailableReceived,
  captchaRequested,
  captchaRequestSettled,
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
  walletReady,
  bitcoinWalletStatusReceived,
  makerSubscriptionRequested,
  makerSubscriptionFailed,
  makerSubscriptionCommandCompleted,
  makerSubscriptionRetryRequested,
  makerSubscribed,
  makerQuoteReceived,
  redialScheduledReceived,
  peerConnectionStatusReceived,
  memoryUsageReceived,
  memoryUsageRequested,
  memoryUsageSucceeded,
  memoryUsageFailed,
  moneroScannerWorkloadReceived,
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
  engineDeathReceived,
} = browserTakerSlice.actions;

export default browserTakerSlice.reducer;
