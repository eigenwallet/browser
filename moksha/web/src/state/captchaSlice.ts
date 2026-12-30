import { createSlice, isAnyOf, type PayloadAction } from "@reduxjs/toolkit";
import {
  type CaptchaChallenge,
  type CaptchaFinished,
  ConnectionStatus,
} from "gui-shared/models";
import { onEngine } from "@/protocol/engineEvent";
import type {
  CaptchaStatuses,
  WebsiteCaptchaRequest,
} from "@/protocol/captcha";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";
import { deploymentMaker } from "@/shared/lib/siteMaker";
import { engineDeathReceived, extensionReconnected } from "./engineSlice";
import {
  makerSubscriptionRequested,
  makerSubscriptionRetryRequested,
} from "./makerSlice";

export interface CaptchaState {
  captchaChallenges: BrowserCaptchaChallenge[];
  captchaOtherMethodsRunning: string[];
  captchaError: string | null;
  captchaErrorRequest: Pick<CaptchaChallenge, "request_id" | "required"> | null;
  captchaErrorMaker: string | null;
  captchaRequest: CaptchaRequest;
  captchaRetryFailures: number;
  captchaAside: CaptchaAside | null;
  delegatedChallenges: CaptchaStatuses;
  deliveredChallenges: Readonly<Record<string, WebsiteCaptchaRequest>>;
}

export type CaptchaRequest =
  { type: "idle" } | { type: "pending"; retryOf: string | null };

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

const initialState: CaptchaState = {
  captchaChallenges: [],
  captchaOtherMethodsRunning: [],
  captchaError: null,
  captchaErrorRequest: null,
  captchaErrorMaker: null,
  captchaRequest: { type: "idle" },
  captchaRetryFailures: 0,
  captchaAside: null,
  delegatedChallenges: {},
  deliveredChallenges: {},
};

export const captchaSlice = createSlice({
  name: "captcha",
  initialState,
  reducers: {
    captchaRequested(slice, action: PayloadAction<string>) {
      slice.captchaRequest = {
        type: "pending",
        retryOf:
          slice.captchaErrorRequest !== null &&
          action.payload === failedMakerPeer(slice)
            ? slice.captchaErrorRequest.request_id
            : null,
      };
    },
    captchaRequestSettled(
      slice,
      action: PayloadAction<{ makerPeer: string; error: string | null }>,
    ) {
      settle(slice, action.payload.makerPeer, action.payload.error);
    },
    captchaSetAside(slice, action: PayloadAction<CaptchaAside>) {
      slice.captchaAside = action.payload;
    },
    captchaReopened(slice) {
      slice.captchaAside = null;
    },
    delegatedChallengesChanged(slice, action: PayloadAction<CaptchaStatuses>) {
      slice.delegatedChallenges = action.payload;
    },
    websiteCaptchaDelivered(
      slice,
      action: PayloadAction<WebsiteCaptchaRequest>,
    ) {
      slice.deliveredChallenges[action.payload.requestId] = action.payload;
    },
    websiteCaptchaDismissed(slice, action: PayloadAction<string>) {
      for (const [id, request] of Object.entries(slice.deliveredChallenges))
        if (request.nonce === action.payload)
          delete slice.deliveredChallenges[id];
    },
    websiteCaptchasCleared(slice) {
      if (Object.keys(slice.deliveredChallenges).length > 0)
        slice.deliveredChallenges = {};
    },
    captchaFinished(slice, action: PayloadAction<CaptchaFinished>) {
      finish(slice, action.payload);
    },
  },
  extraReducers: (builder) =>
    builder
      .addCase(engineDeathReceived, (slice) => {
        slice.captchaChallenges = [];
        slice.captchaOtherMethodsRunning = [];
        slice.captchaRequest = { type: "idle" };
        slice.captchaAside = null;
      })
      .addCase(extensionReconnected, (slice) => {
        slice.captchaChallenges = [];
        slice.captchaOtherMethodsRunning = [];
        clearFailure(slice);
        slice.captchaAside = null;
      })
      .addMatcher(
        isAnyOf(makerSubscriptionRequested, makerSubscriptionRetryRequested),
        (slice) => {
          clearFailure(slice);
        },
      )
      .addMatcher(onEngine("CaptchaChallenge"), (slice, action) => {
        const { other_methods_running, ...challenge } = action.payload.event;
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
        slice.captchaChallenges.push({
          ...challenge,
          received_at_ms: action.meta.receivedAtMs,
        });
        clearMakerFailure(slice, challenge.maker_address);
      })
      .addMatcher(onEngine("CaptchaFinished"), (slice, action) => {
        finish(slice, action.payload.event);
      })
      .addMatcher(onEngine("CaptchaRequestSettled"), (slice, action) => {
        const { maker_peer_id, error } = action.payload.event;
        settle(slice, maker_peer_id, error ?? null);
      })
      .addMatcher(onEngine("PeerConnection"), (slice, action) => {
        const { peer_id, change } = action.payload.event;
        if (
          change.type === "Connection" &&
          change.content === ConnectionStatus.Connected &&
          peer_id === failedMakerPeer(slice)
        ) {
          clearFailure(slice);
        }
      }),
  selectors: {
    selectCaptchaChallenges: (slice) => slice.captchaChallenges,
    selectCaptchaOtherMethodsRunning: (slice) =>
      slice.captchaOtherMethodsRunning,
    selectCaptchaError: (slice) => slice.captchaError,
    selectCaptchaErrorRequest: (slice) => slice.captchaErrorRequest,
    selectCaptchaErrorMaker: (slice) => slice.captchaErrorMaker,
    selectCaptchaRequest: (slice) => slice.captchaRequest,
    selectCaptchaRetryFailures: (slice) => slice.captchaRetryFailures,
    selectCaptchaAside: (slice) => slice.captchaAside,
    selectDelegatedChallenges: (slice) => slice.delegatedChallenges,
    selectDeliveredChallenges: (slice) => slice.deliveredChallenges,
  },
});

function clearFailure(slice: CaptchaState) {
  slice.captchaError = null;
  slice.captchaErrorRequest = null;
  slice.captchaErrorMaker = null;
  slice.captchaRetryFailures = 0;
}

function clearMakerFailure(slice: CaptchaState, address: string) {
  if (slice.captchaErrorRequest === null) return;
  if (address.split("/p2p/").at(-1) === failedMakerPeer(slice))
    clearFailure(slice);
}

export function failedMakerPeer(slice: CaptchaState) {
  return (slice.captchaErrorMaker ?? deploymentMaker(BUILD_NETWORK).address)
    .split("/p2p/")
    .at(-1);
}

function settle(slice: CaptchaState, makerPeer: string, error: string | null) {
  const ofFailure =
    slice.captchaErrorRequest !== null && makerPeer === failedMakerPeer(slice);
  if (
    ofFailure &&
    (slice.captchaRequest.type !== "pending" ||
      slice.captchaRequest.retryOf === slice.captchaErrorRequest?.request_id)
  ) {
    if (error === null) clearFailure(slice);
    else {
      slice.captchaRetryFailures += 1;
      slice.captchaError = error;
    }
  }
  slice.captchaRequest = { type: "idle" };
}

function finish(slice: CaptchaState, finished: CaptchaFinished) {
  const challenge = slice.captchaChallenges.find(
    (existing) => existing.request_id === finished.request_id,
  );
  slice.captchaChallenges = slice.captchaChallenges.filter(
    (existing) => existing.request_id !== finished.request_id,
  );
  slice.captchaOtherMethodsRunning = slice.captchaOtherMethodsRunning.filter(
    (id) => id !== finished.request_id,
  );
  if (challenge == null || finished.resolution.type === "Cancelled") {
    return;
  }
  if (finished.resolution.type === "Verified") {
    clearMakerFailure(slice, challenge.maker_address);
    if (slice.captchaErrorRequest === null) slice.captchaAside = null;
    return;
  }
  slice.captchaRetryFailures = 0;
  slice.captchaError = finished.resolution.content;
  slice.captchaErrorRequest = {
    request_id: finished.request_id,
    required: challenge.required,
  };
  slice.captchaErrorMaker = challenge.maker_address;
}

export const {
  captchaRequested,
  captchaRequestSettled,
  captchaSetAside,
  captchaReopened,
  captchaFinished,
  delegatedChallengesChanged,
  websiteCaptchaDelivered,
  websiteCaptchaDismissed,
  websiteCaptchasCleared,
} = captchaSlice.actions;

export const {
  selectCaptchaChallenges,
  selectCaptchaOtherMethodsRunning,
  selectCaptchaError,
  selectCaptchaErrorRequest,
  selectCaptchaErrorMaker,
  selectCaptchaRequest,
  selectCaptchaRetryFailures,
  selectCaptchaAside,
  selectDelegatedChallenges,
  selectDeliveredChallenges,
} = captchaSlice.selectors;
