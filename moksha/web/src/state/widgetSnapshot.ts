import { createAction } from "@reduxjs/toolkit";
import type {
  BidQuote,
  BitcoinWalletStatus,
  EngineEvent,
  WalletReady,
} from "gui-shared/models";
import type { EngineLifecycle } from "@/protocol/engineLifecycle";
import type { EngineQueryStatus } from "@/protocol/engineQuery";
import type { EngineSliceState } from "./engineSlice";
import {
  failedMakerPeer,
  type BrowserCaptchaChallenge,
  type CaptchaRequest,
  type CaptchaState,
} from "./captchaSlice";
import type { MakerState } from "./makerSlice";
import type { SpendableBitcoin, WalletState } from "./walletSlice";
import type {
  BrowserStartFlow,
  BrowserSwapDriver,
  SwapsState,
  TerminalSwapDriverTransition,
} from "./swapsSlice";
import type { EngineQueriesState } from "./engineQueriesSlice";
import { PRIVATE_ENGINE_ERROR, publicEngineError } from "./extensionProtocol";

export type WidgetEnginePhase = "starting" | "ready" | "dead";

export type WidgetCaptchaChallenge = Pick<
  BrowserCaptchaChallenge,
  "request_id" | "site_key" | "required"
>;

export interface WidgetBitcoinStatus extends SpendableBitcoin {
  revision: number;
}

export type WidgetStartStep =
  | { type: "Starting" }
  | { type: "Approve"; content: { answer?: boolean } }
  | { type: "Run" };

export interface WidgetStartFlow {
  swap_id: string;
  request: { step: WidgetStartStep };
}

type SwapProgress = SwapsState["progress"][string];

export interface WidgetSwapProgress {
  curr: Pick<SwapProgress["curr"], "type">;
  prev: Pick<NonNullable<SwapProgress["prev"]>, "type"> | null;
}

export type WidgetSwapDriver = Omit<
  BrowserSwapDriver,
  "flow_id" | "terminalId" | "runId"
>;

export interface WidgetSnapshot {
  engine: { phase: WidgetEnginePhase };
  captcha: {
    captchaChallenges: WidgetCaptchaChallenge[];
    captchaError: string | null;
    captchaErrorRequest: CaptchaState["captchaErrorRequest"];
    captchaRequest: CaptchaRequest;
    captchaRetryFailures: CaptchaState["captchaRetryFailures"];
  };
  maker: {
    quotes: Record<string, BidQuote>;
    nextRedialAttemptAtMs: Record<string, number>;
  };
  wallet: {
    wallet: string | null;
    bitcoin: WidgetBitcoinStatus | null;
    activeWalletOperation: WalletState["activeWalletOperation"];
  };
  engineQueries: { swapDrivers: EngineQueryStatus };
  swaps: {
    progress: Record<string, WidgetSwapProgress>;
    drivers: Record<string, WidgetSwapDriver>;
    startFlows: Record<string, WidgetStartFlow>;
  };
}

export interface WidgetSource {
  engine: EngineSliceState;
  captcha: CaptchaState;
  maker: MakerState;
  wallet: WalletState;
  swaps: SwapsState;
  engineQueries: EngineQueriesState;
}

export interface WidgetScope {
  makerPeer: string;
  ownsSwap: (swapId: string) => boolean;
  walletToken: (wallet: WalletReady) => string;
  bitcoinRevision: (status: BitcoinWalletStatus) => number;
}

export function websiteCaptchaChallenges(
  captcha: CaptchaState,
): BrowserCaptchaChallenge[] {
  return captcha.captchaChallenges.filter(
    (challenge) =>
      !captcha.captchaOtherMethodsRunning.includes(challenge.request_id),
  );
}

function publicQuery(value: EngineQueryStatus): EngineQueryStatus {
  switch (value.type) {
    case "pending":
      return {
        type: value.type,
        request_id: value.request_id,
        response_received: value.response_received,
      };
    case "failed":
      return { type: value.type, error: publicEngineError(value.error) };
    default:
      return { type: value.type };
  }
}

function publicCaptchaRequest(
  value: CaptchaRequest,
  failure: string | null,
): CaptchaRequest {
  return value.type === "pending"
    ? {
        type: "pending",
        retryOf: value.retryOf === failure ? failure : null,
      }
    : { type: "idle" };
}

function widgetQuote({
  price,
  min_quantity,
  max_quantity,
  refund_policy,
  reserve_proof,
}: BidQuote): BidQuote {
  return {
    price,
    min_quantity,
    max_quantity,
    refund_policy:
      refund_policy.type === "FullRefund"
        ? { type: refund_policy.type }
        : {
            type: refund_policy.type,
            content: {
              anti_spam_deposit_ratio:
                refund_policy.content.anti_spam_deposit_ratio,
            },
          },
    ...(reserve_proof === undefined
      ? {}
      : {
          reserve_proof: {
            address: reserve_proof.address,
            proof: reserve_proof.proof,
            message: reserve_proof.message,
          },
        }),
  };
}

function publicTerminal(
  terminal: TerminalSwapDriverTransition,
): TerminalSwapDriverTransition {
  switch (terminal.type) {
    case "Completed":
    case "Cancelled":
      return { type: terminal.type };
    case "StoppedBeforeLock":
      return { type: terminal.type, content: { kind: terminal.content.kind } };
    case "Failed":
      return {
        type: terminal.type,
        content: { error: PRIVATE_ENGINE_ERROR, kind: terminal.content.kind },
      };
  }
}

function publicDriver({
  kind,
  phase,
  terminal,
}: BrowserSwapDriver): WidgetSwapDriver {
  return {
    kind,
    phase,
    terminal: terminal === null ? null : publicTerminal(terminal),
  };
}

function widgetStartFlow({
  swap_id,
  request,
}: BrowserStartFlow): WidgetStartFlow {
  const { step } = request;
  return {
    swap_id,
    request: {
      step:
        step.type === "Approve"
          ? { type: "Approve", content: { answer: step.content.answer } }
          : { type: step.type },
    },
  };
}

export function widgetSnapshot(
  state: WidgetSource,
  { makerPeer, ownsSwap, walletToken, bitcoinRevision }: WidgetScope,
): WidgetSnapshot {
  const { engine, captcha, maker, wallet, engineQueries, swaps } = state;
  const ofMaker = <T, U>(
    byPeer: Record<string, T>,
    part: (value: T) => U,
  ): Record<string, U> =>
    Object.hasOwn(byPeer, makerPeer)
      ? { [makerPeer]: part(byPeer[makerPeer]) }
      : {};
  const ofSwaps = <T, U>(
    bySwap: Record<string, T>,
    part: (value: T) => U,
  ): Record<string, U> =>
    Object.fromEntries(
      Object.entries(bySwap)
        .filter(([swapId]) => ownsSwap(swapId))
        .map(([swapId, value]) => [swapId, part(value)]),
    );
  const { phase } = engine.lifecycle;
  const ownFailure = failedMakerPeer(captcha) === makerPeer;
  const failure = ownFailure ? captcha.captchaErrorRequest : null;
  return {
    engine: { phase: phase === "downloading" ? "starting" : phase },
    captcha: {
      captchaChallenges: websiteCaptchaChallenges(captcha).map(
        ({ request_id, site_key, required }) => ({
          request_id,
          site_key,
          required,
        }),
      ),
      captchaError:
        captcha.captchaError === null || !ownFailure
          ? null
          : publicEngineError(captcha.captchaError),
      captchaErrorRequest:
        failure === null
          ? null
          : {
              request_id: failure.request_id,
              required: failure.required,
            },
      captchaRequest: publicCaptchaRequest(
        captcha.captchaRequest,
        failure?.request_id ?? null,
      ),
      captchaRetryFailures: ownFailure ? captcha.captchaRetryFailures : 0,
    },
    maker: {
      quotes: ofMaker(maker.quotes, widgetQuote),
      nextRedialAttemptAtMs: ofMaker(maker.nextRedialAttemptAtMs, (at) => at),
    },
    wallet: {
      wallet: wallet.wallet === null ? null : walletToken(wallet.wallet),
      bitcoin:
        wallet.bitcoin === null
          ? null
          : {
              revision: bitcoinRevision(wallet.bitcoin),
              max_giveable_sats: wallet.bitcoin.max_giveable_sats,
              max_giveable_fee_sats: wallet.bitcoin.max_giveable_fee_sats,
            },
      activeWalletOperation: wallet.activeWalletOperation,
    },
    engineQueries: { swapDrivers: publicQuery(engineQueries.swapDrivers) },
    swaps: {
      progress: ofSwaps(swaps.progress, ({ curr, prev }) => ({
        curr: { type: curr.type },
        prev: prev === null ? null : { type: prev.type },
      })),
      drivers: ofSwaps(swaps.drivers, publicDriver),
      startFlows: Object.fromEntries(
        Object.entries(swaps.startFlows)
          .filter(([, flow]) => ownsSwap(flow.swap_id))
          .map(([flowId, flow]) => [flowId, widgetStartFlow(flow)]),
      ),
    },
  };
}

export interface WidgetEventScope {
  makerAddress: string;
  makerPeer: string;
  ownsEstimate: (queryId: string) => boolean;
}

export function widgetEngineMessage(
  data: string,
  { makerAddress, makerPeer, ownsEstimate }: WidgetEventScope,
): string | null {
  const message = JSON.parse(data) as EngineEvent;
  switch (message.channelName) {
    case "BitcoinLockAmountEstimate": {
      const { event } = message;
      if (!ownsEstimate(event.query_id)) return null;
      return JSON.stringify({
        channelName: message.channelName,
        event: {
          query_id: event.query_id,
          purpose: event.purpose,
          entered_sats: event.entered_sats,
          lock_sats: event.lock_sats,
          fee_sats: event.fee_sats,
          apollo_fee_sats: event.apollo_fee_sats,
        },
      });
    }
    case "MakerSubscribed": {
      const { event } = message;
      if (event.maker !== makerAddress) return null;
      return JSON.stringify({
        channelName: message.channelName,
        event: { maker: event.maker, peer_id: event.peer_id },
      });
    }
    case "PeerConnection": {
      const { peer_id, change } = message.event;
      if (peer_id !== makerPeer || change.type !== "Connection") return null;
      return JSON.stringify({
        channelName: message.channelName,
        event: {
          peer_id,
          change: { type: change.type, content: change.content },
        },
      });
    }
    default:
      return null;
  }
}

export const widgetSnapshotReceived =
  createAction<WidgetSnapshot>("widget/snapshot");

export const widgetBitcoinChanged = createAction("widget/bitcoinChanged");

export const widgetWalletChanged = createAction("widget/walletChanged");

export function widgetLifecycle(
  current: EngineLifecycle,
  phase: WidgetEnginePhase,
): EngineLifecycle {
  if (current.phase === phase) return current;
  return phase === "dead"
    ? {
        phase,
        death: { reason: PRIVATE_ENGINE_ERROR },
        wasReady: current.phase === "ready",
      }
    : { phase };
}
