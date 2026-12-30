import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import {
  BitcoinWithdrawDiscardReason,
  type BitcoinWithdrawStep,
} from "gui-shared/models";
import { onEngine } from "@/protocol/engineEvent";
import { engineDeathReceived } from "./engineSlice";
import { walletReady } from "./walletSlice";

export interface WithdrawDraft {
  address: string;
  amount: string;
  all: boolean;
}

export interface WithdrawState {
  draft: WithdrawDraft;
  shown: {
    flowId: string;
    step: BitcoinWithdrawStep;
  } | null;
  fingerprint: string | null;
}

export const PERSISTED_WITHDRAW_FIELDS = ["shown", "fingerprint"] as const;

const EMPTY_DRAFT: WithdrawDraft = { address: "", amount: "", all: false };

const initialState: WithdrawState = {
  draft: EMPTY_DRAFT,
  shown: null,
  fingerprint: null,
};

const emptied = ({ fingerprint }: WithdrawState): WithdrawState => ({
  ...initialState,
  fingerprint,
});

export function engineStopped(step: BitcoinWithdrawStep): BitcoinWithdrawStep {
  if (isLastStep(step)) return step;
  return {
    type: "Failed",
    content: {
      error: "The wallet engine stopped before the withdrawal ended.",
      maybe_published: step.type === "Publishing",
    },
  };
}

function canEnter(shown: WithdrawState["shown"]): boolean {
  return (
    shown === null ||
    shown.step.type === "Failed" ||
    shown.step.type === "Discarded"
  );
}

function isLastStep(step: BitcoinWithdrawStep): boolean {
  switch (step.type) {
    case "Building":
    case "Confirm":
    case "Publishing":
      return false;
    case "Published":
    case "Discarded":
    case "Failed":
      return true;
  }
}

export const withdrawSlice = createSlice({
  name: "withdraw",
  initialState,
  reducers: {
    withdrawDraftChanged(slice, action: PayloadAction<Partial<WithdrawDraft>>) {
      if (!canEnter(slice.shown)) return;
      slice.draft = { ...slice.draft, ...action.payload };
    },
    withdrawRequested: {
      reducer(
        slice,
        action: PayloadAction<{
          flowId: string;
          address: string;
          amountSats: number | null;
        }>,
      ) {
        if (!canEnter(slice.shown)) return;
        slice.shown = {
          flowId: action.payload.flowId,
          step: { type: "Building" },
        };
      },
      prepare: (address: string, amountSats: number | null) => ({
        payload: { flowId: crypto.randomUUID(), address, amountSats },
      }),
    },
    withdrawRefused(
      slice,
      action: PayloadAction<{ flowId: string; error: string }>,
    ) {
      if (
        slice.shown?.flowId !== action.payload.flowId ||
        slice.shown.step.type !== "Building"
      )
        return;
      slice.shown.step = {
        type: "Failed",
        content: {
          error: `The withdrawal did not start: ${action.payload.error}`,
          maybe_published: false,
        },
      };
    },
    withdrawFinished(slice, action: PayloadAction<string>) {
      if (
        slice.shown?.flowId === action.payload &&
        (slice.shown.step.type === "Published" ||
          slice.shown.step.type === "Failed")
      )
        return emptied(slice);
    },
  },
  extraReducers: (builder) =>
    builder
      .addCase(walletReady, (slice, action) => {
        const { fingerprint } = action.payload;
        const step = slice.shown && engineStopped(slice.shown.step);
        if (
          slice.fingerprint !== fingerprint ||
          step?.type !== "Failed" ||
          !step.content.maybe_published
        )
          return { ...initialState, fingerprint };
        slice.shown!.step = step;
      })
      .addCase(engineDeathReceived, (slice) => {
        if (slice.shown !== null)
          slice.shown.step = engineStopped(slice.shown.step);
      })
      .addMatcher(onEngine("BitcoinWithdraw"), (slice, action) => {
        const { flow_id, step } = action.payload.event;
        if (slice.shown?.flowId !== flow_id) return;
        if (
          step.type === "Discarded" &&
          step.content.reason === BitcoinWithdrawDiscardReason.Rejected
        )
          return emptied(slice);
        slice.shown.step = step;
      }),
  selectors: {
    selectWithdrawDraft: (slice) => slice.draft,
    selectShownWithdrawal: (slice) => slice.shown,
    selectWithdrawalRunning: (slice) =>
      slice.shown !== null && !isLastStep(slice.shown.step),
    selectShownWithdrawStep: (slice) => slice.shown?.step ?? null,
  },
});

export const {
  withdrawDraftChanged,
  withdrawRequested,
  withdrawRefused,
  withdrawFinished,
} = withdrawSlice.actions;

export const {
  selectWithdrawDraft,
  selectShownWithdrawal,
  selectShownWithdrawStep,
  selectWithdrawalRunning,
} = withdrawSlice.selectors;
