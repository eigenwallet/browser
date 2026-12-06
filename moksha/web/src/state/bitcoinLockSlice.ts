import {
  createAction,
  createSlice,
  type PayloadAction,
} from "@reduxjs/toolkit";
import {
  type BitcoinLockAmountEstimate,
  type BitcoinLockAmountInput,
  BitcoinLockEstimatePurpose,
} from "gui-shared/models";
import { onEngine } from "@/protocol/engineEvent";
import {
  engineQueryFailed,
  engineQueryResponseReceived,
  engineQuerySucceeded,
  failedEngineQuery,
  type EngineQueryStatus,
  idleEngineQuery,
} from "@/protocol/engineQuery";
import { extensionReconnected } from "./engineSlice";
import { engineQueriesStopped } from "./engineQueriesSlice";
import { walletReady } from "./walletSlice";
import { widgetBitcoinChanged, widgetWalletChanged } from "./widgetSnapshot";

export const bitcoinLockEstimateWanted = createAction<{
  purpose: BitcoinLockEstimatePurpose;
  input: BitcoinLockAmountInput;
}>("bitcoinLock/estimateWanted");

export interface BitcoinLockState {
  bitcoinAmountInput: string;
  selectedBitcoinLockAmount: BitcoinLockAmountEstimate | null;
  bitcoinLockEstimates: Partial<
    Record<BitcoinLockEstimatePurpose, BitcoinLockAmountEstimate>
  >;
  bitcoinLockEstimateStatus: Record<
    BitcoinLockEstimatePurpose,
    EngineQueryStatus
  >;
  bitcoinLockEstimateInputs: Partial<
    Record<BitcoinLockEstimatePurpose, BitcoinLockAmountInput>
  >;
}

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

const initialState: BitcoinLockState = {
  bitcoinAmountInput: "",
  selectedBitcoinLockAmount: null,
  bitcoinLockEstimates: {},
  bitcoinLockEstimateStatus: bitcoinLockEstimateStatuses(),
  bitcoinLockEstimateInputs: {},
};

function clearEstimates(slice: BitcoinLockState) {
  slice.selectedBitcoinLockAmount = null;
  slice.bitcoinLockEstimates = {};
  slice.bitcoinLockEstimateStatus = bitcoinLockEstimateStatuses();
  slice.bitcoinLockEstimateInputs = {};
}

export const bitcoinLockSlice = createSlice({
  name: "bitcoinLock",
  initialState,
  reducers: {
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
  },
  extraReducers: (builder) =>
    builder
      .addCase(engineQueriesStopped, (slice, action) => {
        for (const purpose of Object.values(BitcoinLockEstimatePurpose)) {
          slice.bitcoinLockEstimateStatus[purpose] = failedEngineQuery(
            action.payload,
          );
        }
      })
      .addCase(bitcoinLockEstimateWanted, (slice, action) => {
        slice.bitcoinLockEstimateInputs[action.payload.purpose] =
          action.payload.input;
      })
      .addCase(walletReady, clearEstimates)
      .addCase(widgetWalletChanged, clearEstimates)
      .addCase(extensionReconnected, clearEstimates)
      .addCase(widgetBitcoinChanged, clearEstimates)
      .addMatcher(onEngine("BitcoinLockAmountEstimate"), (slice, action) => {
        const estimate = action.payload.event;
        const status = slice.bitcoinLockEstimateStatus[estimate.purpose];
        if (
          status.type !== "pending" ||
          status.request_id !== estimate.query_id
        )
          return;

        slice.bitcoinLockEstimates[estimate.purpose] = estimate;
        slice.bitcoinLockEstimateStatus[estimate.purpose] =
          engineQueryResponseReceived(status);
      })
      .addMatcher(onEngine("BitcoinWalletStatus"), clearEstimates),
  selectors: {
    selectBitcoinAmountInput: (slice) => slice.bitcoinAmountInput,
    selectSelectedBitcoinLockAmount: (slice) => slice.selectedBitcoinLockAmount,
    selectBitcoinLockEstimates: (slice) => slice.bitcoinLockEstimates,
    selectBitcoinLockEstimateStatus: (
      slice,
      purpose: BitcoinLockEstimatePurpose,
    ) => slice.bitcoinLockEstimateStatus[purpose],
    selectBitcoinLockEstimateInputs: (slice) =>
      slice.bitcoinLockEstimateInputs,
  },
});

export const {
  setBitcoinAmountInput,
  bitcoinQuickAmountSelected,
  bitcoinLockEstimateRequested,
  bitcoinLockEstimateSucceeded,
  bitcoinLockEstimateFailed,
} = bitcoinLockSlice.actions;

export const {
  selectBitcoinAmountInput,
  selectSelectedBitcoinLockAmount,
  selectBitcoinLockEstimates,
  selectBitcoinLockEstimateStatus,
  selectBitcoinLockEstimateInputs,
} = bitcoinLockSlice.selectors;

export function sameEstimateInput(
  left: BitcoinLockAmountInput | undefined,
  right: BitcoinLockAmountInput,
): boolean {
  if (left?.type === "Entered" && right.type === "Entered")
    return left.content.entered_sats === right.content.entered_sats;
  if (left?.type === "Locked" && right.type === "Locked")
    return left.content.lock_sats === right.content.lock_sats;
  return false;
}
