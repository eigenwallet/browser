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
}

const EMPTY_DRAFT: WithdrawDraft = { address: "", amount: "", all: false };

const initialState: WithdrawState = { draft: EMPTY_DRAFT, shown: null };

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
      if (slice.shown?.flowId !== action.payload.flowId) return;
      slice.shown.step = {
        type: "Failed",
        content: {
          error: `The withdrawal did not start: ${action.payload.error}`,
          maybe_published: false,
        },
      };
    },
    withdrawFinished(slice) {
      finishShown(slice);
    },
  },
  extraReducers: (builder) =>
    builder
      .addCase(walletReady, () => initialState)
      .addCase(engineDeathReceived, (slice) => {
        if (slice.shown === null || isLastStep(slice.shown.step)) return;
        slice.shown.step = {
          type: "Failed",
          content: {
            error: "The wallet engine stopped before the withdrawal ended.",
            maybe_published: slice.shown.step.type === "Publishing",
          },
        };
      })
      .addMatcher(onEngine("BitcoinWithdraw"), (slice, action) => {
        const { flow_id, step } = action.payload.event;
        if (slice.shown?.flowId !== flow_id) return;
        slice.shown.step = step;
        if (
          step.type === "Discarded" &&
          step.content.reason === BitcoinWithdrawDiscardReason.Rejected
        )
          finishShown(slice);
      }),
  selectors: {
    selectWithdrawDraft: (slice) => slice.draft,
    selectShownWithdrawStep: (slice) => slice.shown?.step ?? null,
  },
});

function finishShown(slice: WithdrawState) {
  if (slice.shown === null || !isLastStep(slice.shown.step)) return;
  slice.shown = null;
  slice.draft = EMPTY_DRAFT;
}

export const {
  withdrawDraftChanged,
  withdrawRequested,
  withdrawRefused,
  withdrawFinished,
} = withdrawSlice.actions;

export const { selectWithdrawDraft, selectShownWithdrawStep } =
  withdrawSlice.selectors;
