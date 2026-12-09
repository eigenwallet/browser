import {
  type BidQuote,
  type BitcoinLockAmountEstimate,
  BitcoinLockEstimatePurpose,
} from "gui-shared/models";
import type { EngineQueryStatus } from "@/protocol/engineQuery";
import type { SpendableBitcoin } from "@/state/walletSlice";
import {
  amountEstimateIsValid,
  amountEstimateValidationError,
  BITCOIN_DUST_SATS,
  fractionOfMaximum,
  maximumEstimate,
  minimumLockSats,
  parseBtcToSats,
  roundPresetSats,
  roundUpToThreeDigits,
} from "./swapAmount";

export interface SwapSetupInputs {
  quote: BidQuote;
  walletStatus: SpendableBitcoin | null;
  bitcoinAmountInput: string;
  selectedAmount: BitcoinLockAmountEstimate | null;
  estimates: Partial<
    Record<BitcoinLockEstimatePurpose, BitcoinLockAmountEstimate>
  >;
  enteredEstimateStatus: EngineQueryStatus;
  moneroAddress: string;
  isWidget: boolean;
}

export type FractionEstimate = {
  purpose: BitcoinLockEstimatePurpose;
  testId: string;
  expectedEntered: number | null;
  estimate: BitcoinLockAmountEstimate | null;
};

export interface SwapSetupModel {
  enteredSats: number | null;
  amountEstimate: BitcoinLockAmountEstimate | null;
  amountEstimateError: string | null;
  amountEstimateIsPending: boolean;
  amountValidationError: string | null;
  amountIsValid: boolean;
  swapIsValid: boolean;
  estimatedReceivePiconero: number | null;
  minEstimate: BitcoinLockAmountEstimate | null;
  minimumSats: number | null;
  makerMaximum: BitcoinLockAmountEstimate | null;
  fractionEstimates: FractionEstimate[];
  defaultEstimate: BitcoinLockAmountEstimate | null;
}

const FRACTIONS = [
  {
    percentage: 25,
    purpose: BitcoinLockEstimatePurpose.Quarter,
    testId: "swap-amount-25",
  },
  {
    percentage: 50,
    purpose: BitcoinLockEstimatePurpose.Half,
    testId: "swap-amount-50",
  },
  {
    percentage: 75,
    purpose: BitcoinLockEstimatePurpose.ThreeQuarters,
    testId: "swap-amount-75",
  },
] as const;

export function swapSetupModel({
  quote,
  walletStatus,
  bitcoinAmountInput,
  selectedAmount,
  estimates,
  enteredEstimateStatus,
  moneroAddress,
  isWidget,
}: SwapSetupInputs): SwapSetupModel {
  const enteredSats = parseBtcToSats(bitcoinAmountInput);
  const enteredEstimate = estimates[BitcoinLockEstimatePurpose.Entered];
  const amountEstimate =
    selectedAmount?.entered_sats === enteredSats
      ? selectedAmount
      : enteredEstimate?.entered_sats === enteredSats
        ? enteredEstimate
        : null;
  const minEstimate = estimates[BitcoinLockEstimatePurpose.Min] ?? null;
  const minimumTotalSats =
    minEstimate?.lock_sats === minimumLockSats(quote)
      ? minEstimate.entered_sats
      : null;
  const amountBelowMinimumError =
    amountEstimate == null &&
    enteredSats != null &&
    minimumTotalSats != null &&
    enteredSats < minimumTotalSats
      ? quote.min_quantity > BITCOIN_DUST_SATS
        ? "Amount is too small for the maker's minimum plus the Bitcoin fees."
        : "Amount is too small to pay the Bitcoin fees. Enter a larger amount."
      : null;
  const amountEstimateError =
    amountEstimate == null &&
    enteredEstimateStatus.type === "failed" &&
    amountBelowMinimumError == null
      ? enteredEstimateStatus.error
      : null;
  const amountIsValid =
    walletStatus != null &&
    amountEstimateIsValid(amountEstimate, quote, walletStatus);
  const amountValidationError =
    bitcoinAmountInput === ""
      ? null
      : enteredSats == null
        ? "Enter a plain BTC amount with no more than 8 decimal places."
        : enteredSats <= BITCOIN_DUST_SATS
          ? "Enter more than the Bitcoin dust amount."
          : amountBelowMinimumError != null
            ? amountBelowMinimumError
            : amountEstimateError != null
              ? "Could not estimate Bitcoin fees."
              : amountEstimate != null && walletStatus != null
                ? amountEstimateValidationError(
                    amountEstimate,
                    quote,
                    walletStatus,
                  )
                : null;
  const amountEstimateIsPending =
    enteredSats != null &&
    enteredSats > BITCOIN_DUST_SATS &&
    amountEstimate == null &&
    enteredEstimateStatus.type === "pending";
  const swapIsValid =
    amountIsValid && (isWidget || moneroAddress.trim() !== "");
  const estimatedReceivePiconero =
    amountEstimate != null && quote.price > 0
      ? Math.floor((amountEstimate.lock_sats / quote.price) * 1_000_000_000_000)
      : null;
  const makerMaximumEstimate = estimates[BitcoinLockEstimatePurpose.Max];
  const makerMaximum =
    makerMaximumEstimate?.lock_sats === quote.max_quantity
      ? makerMaximumEstimate
      : null;
  const exactMinimumSats =
    minEstimate?.lock_sats === quote.min_quantity
      ? Math.min(
          minEstimate.lock_sats + 5 * minEstimate.fee_sats,
          makerMaximum?.entered_sats ?? Infinity,
        )
      : null;
  const roundMinimumSats =
    exactMinimumSats == null ? null : roundUpToThreeDigits(exactMinimumSats);
  const minimumSats =
    roundMinimumSats == null || makerMaximum == null
      ? null
      : roundMinimumSats <= makerMaximum.entered_sats
        ? roundMinimumSats
        : exactMinimumSats;
  const maxEstimate =
    walletStatus == null
      ? null
      : maximumEstimate(walletStatus, quote, makerMaximum);
  const fractionEstimates: FractionEstimate[] = FRACTIONS.map(
    ({ percentage, purpose, testId }) => ({
      purpose,
      testId,
      expectedEntered:
        makerMaximum == null
          ? null
          : roundPresetSats(
              fractionOfMaximum(makerMaximum.entered_sats, percentage),
              minEstimate?.lock_sats === quote.min_quantity
                ? minEstimate.entered_sats
                : quote.min_quantity,
              makerMaximum.entered_sats,
            ),
      estimate: estimates[purpose] ?? null,
    }),
  );
  const defaultEstimate =
    maxEstimate == null
      ? null
      : maxEstimate.lock_sats > 0
        ? maxEstimate
        : minimumSats == null
          ? null
          : minEstimate;

  return {
    enteredSats,
    amountEstimate,
    amountEstimateError,
    amountEstimateIsPending,
    amountValidationError,
    amountIsValid,
    swapIsValid,
    estimatedReceivePiconero,
    minEstimate,
    minimumSats,
    makerMaximum,
    fractionEstimates,
    defaultEstimate,
  };
}
