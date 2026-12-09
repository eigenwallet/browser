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
  captchaErrorRequest: string | null;
  captchaRequest: CaptchaRequest;
  captchaAside: CaptchaAside | null;
  delegatedChallenges: CaptchaStatuses;
  deliveredChallenges: Readonly<Record<string, WebsiteCaptchaRequest>>;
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

const initialState: CaptchaState = {
  captchaChallenges: [],
  captchaOtherMethodsRunning: [],
  captchaError: null,
  captchaErrorRequest: null,
  captchaRequest: { type: "idle" },
  captchaAside: null,
  delegatedChallenges: {},
  deliveredChallenges: {},
};

export const captchaSlice = createSlice({
  name: "captcha",
  initialState,
  reducers: {
    captchaRequested(slice) {
      slice.captchaRequest = { type: "pending" };
    },
    captchaRequestSettled(slice, action: PayloadAction<string | null>) {
      settle(slice, action.payload);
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
        slice.captchaError = null;
        slice.captchaErrorRequest = null;
        slice.captchaAside = null;
      })
      .addMatcher(
        isAnyOf(makerSubscriptionRequested, makerSubscriptionRetryRequested),
        (slice) => {
          slice.captchaError = null;
          slice.captchaErrorRequest = null;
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
        slice.captchaError = null;
        slice.captchaErrorRequest = null;
      })
      .addMatcher(onEngine("CaptchaFinished"), (slice, action) => {
        finish(slice, action.payload.event);
      })
      .addMatcher(onEngine("CaptchaRequestSettled"), (slice, action) => {
        settle(slice, action.payload.event.error ?? null);
      })
      .addMatcher(onEngine("PeerConnection"), (slice, action) => {
        const { peer_id, change } = action.payload.event;
        if (
          change.type === "Connection" &&
          change.content === ConnectionStatus.Connected &&
          peer_id ===
            deploymentMaker(BUILD_NETWORK).address.split("/p2p/").at(-1)
        ) {
          slice.captchaError = null;
          slice.captchaErrorRequest = null;
        }
      }),
  selectors: {
    selectCaptchaChallenges: (slice) => slice.captchaChallenges,
    selectCaptchaOtherMethodsRunning: (slice) =>
      slice.captchaOtherMethodsRunning,
    selectCaptchaError: (slice) => slice.captchaError,
    selectCaptchaErrorRequest: (slice) => slice.captchaErrorRequest,
    selectCaptchaRequest: (slice) => slice.captchaRequest,
    selectCaptchaAside: (slice) => slice.captchaAside,
    selectDelegatedChallenges: (slice) => slice.delegatedChallenges,
    selectDeliveredChallenges: (slice) => slice.deliveredChallenges,
  },
});

function settle(slice: CaptchaState, error: string | null) {
  if (error != null) {
    slice.captchaRequest = { type: "failed", error };
    return;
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
    slice.captchaError = null;
    slice.captchaErrorRequest = null;
    slice.captchaAside = null;
    return;
  }
  slice.captchaError = finished.resolution.content;
  slice.captchaErrorRequest = finished.request_id;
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
  selectCaptchaRequest,
  selectCaptchaAside,
  selectDelegatedChallenges,
  selectDeliveredChallenges,
} = captchaSlice.selectors;
