import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import {
  type BidQuote,
  type BitcoinNetwork,
  ConnectionStatus,
} from "gui-shared/models";
import { onEngine } from "@/protocol/engineEvent";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";
import { deploymentMaker } from "@/shared/lib/siteMaker";
import { extensionReconnected } from "./engineSlice";
import { walletReady } from "./walletSlice";
import { widgetWalletChanged } from "./widgetSnapshot";

export interface MakerState {
  makerSubscription: MakerSubscription | null;
  nextRedialAttemptAtMs: Record<string, number>;
  lastDialErrors: Record<string, { error: string; at_ms: number }>;
  quotes: Record<string, BidQuote>;
}

export type MakerSubscription =
  | { type: "requested"; maker: string; request_id: string }
  | { type: "failed"; maker: string; error: string }
  | { type: "subscribed"; maker: string; peer_id: string };

export function makerQuoteUrl(network: BitcoinNetwork): string | undefined {
  return deploymentMaker(network).quoteUrl;
}

export function makerDialAddresses(network: BitcoinNetwork): string[] {
  const maker = deploymentMaker(network);
  return maker.addresses ?? [maker.address];
}

export function captchaRetryAddresses(
  network: BitcoinNetwork,
  failedMaker: string | null,
): string[] {
  const peer = (address: string) => address.split("/p2p/").at(-1);
  if (
    failedMaker === null ||
    peer(failedMaker) === peer(deploymentMaker(network).address)
  )
    return makerDialAddresses(network);
  return [failedMaker];
}

const initialState: MakerState = {
  makerSubscription: null,
  nextRedialAttemptAtMs: {},
  lastDialErrors: {},
  quotes: {},
};

export const makerSlice = createSlice({
  name: "maker",
  initialState,
  reducers: {
    makerSubscriptionRequested(
      slice,
      action: PayloadAction<{ maker: string; request_id: string }>,
    ) {
      slice.makerSubscription = { type: "requested", ...action.payload };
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
    },
  },
  extraReducers: (builder) =>
    builder
      .addCase(walletReady, () => initialState)
      .addCase(widgetWalletChanged, () => initialState)
      .addCase(extensionReconnected, (slice) => {
        slice.makerSubscription = null;
      })
      .addMatcher(onEngine("MakerSubscribed"), (slice, action) => {
        const subscribed = action.payload.event;
        if (deploymentMaker(BUILD_NETWORK).address !== subscribed.maker) {
          return;
        }

        slice.makerSubscription = { type: "subscribed", ...subscribed };
      })
      .addMatcher(onEngine("MakerQuote"), (slice, action) => {
        slice.quotes[action.payload.event.peer_id] = action.payload.event.quote;
      })
      .addMatcher(onEngine("PeerRedialScheduled"), (slice, action) => {
        const { peer_id, next_dial_in_ms } = action.payload.event;
        slice.nextRedialAttemptAtMs[peer_id] =
          action.meta.receivedAtMs + next_dial_in_ms;
      })
      .addMatcher(onEngine("PeerConnection"), (slice, action) => {
        const { peer_id, change } = action.payload.event;
        if (change.type === "DialError") {
          slice.lastDialErrors[peer_id] = {
            error: change.content,
            at_ms: action.meta.receivedAtMs,
          };
          return;
        }
        if (
          change.type === "Connection" &&
          change.content !== ConnectionStatus.Disconnected
        ) {
          delete slice.nextRedialAttemptAtMs[peer_id];
        }
      }),
  selectors: {
    selectMakerSubscription: (slice) => slice.makerSubscription,
    selectNextRedialAttemptAtMs: (slice) => slice.nextRedialAttemptAtMs,
    selectLastDialErrors: (slice) => slice.lastDialErrors,
    selectQuotes: (slice) => slice.quotes,
  },
});

export const {
  makerSubscriptionRequested,
  makerSubscriptionFailed,
  makerSubscriptionCommandCompleted,
  makerSubscriptionRetryRequested,
} = makerSlice.actions;

export const {
  selectMakerSubscription,
  selectNextRedialAttemptAtMs,
  selectLastDialErrors,
  selectQuotes,
} = makerSlice.selectors;
