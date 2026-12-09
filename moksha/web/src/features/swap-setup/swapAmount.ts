import type {
  BidQuote,
  BitcoinLockAmountEstimate,
  BitcoinWalletStatus,
} from "gui-shared/models";
import { BitcoinLockEstimatePurpose } from "gui-shared/models";
import type { SpendableBitcoin } from "@/state/walletSlice";

export const BITCOIN_DUST_SATS = 546;
const SATS_PER_BTC = 100_000_000n;

export function scheduleDefaultAmount(
  clearedAt: number | null,
  selectDefault: () => void,
): (() => void) | undefined {
  if (clearedAt == null) {
    selectDefault();
    return;
  }

  const timeout = setTimeout(
    selectDefault,
    Math.max(0, clearedAt + 10_000 - Date.now()),
  );
  return () => clearTimeout(timeout);
}

export function parseBtcToSats(value: string): number | null {
  const match = /^(\d+)(?:\.(\d{1,8}))?$/.exec(value);
  if (match == null) {
    return null;
  }

  const [, whole, fraction = ""] = match;
  const sats = BigInt(whole) * SATS_PER_BTC + BigInt(fraction.padEnd(8, "0"));
  if (sats > BigInt(Number.MAX_SAFE_INTEGER)) {
    return null;
  }

  return Number(sats);
}

export function formatSatsForBtcInput(sats: number): string {
  if (!Number.isSafeInteger(sats) || sats < 0) {
    throw new Error(`${sats} is not a non-negative integer satoshi amount`);
  }

  const amount = BigInt(sats);
  const whole = amount / SATS_PER_BTC;
  const fraction = (amount % SATS_PER_BTC)
    .toString()
    .padStart(8, "0")
    .replace(/0+$/, "");

  return fraction === "" ? whole.toString() : `${whole}.${fraction}`;
}

export function minimumLockSats(quote: BidQuote): number {
  return Math.max(quote.min_quantity, BITCOIN_DUST_SATS + 1);
}

export function walletMaximumEstimate(
  status: SpendableBitcoin,
): BitcoinLockAmountEstimate | null {
  const entered = status.max_giveable_sats + status.max_giveable_fee_sats;
  if (!Number.isSafeInteger(entered)) {
    return null;
  }

  return {
    query_id: "wallet-status",
    purpose: BitcoinLockEstimatePurpose.Max,
    entered_sats: entered,
    lock_sats: status.max_giveable_sats,
    fee_sats: status.max_giveable_fee_sats,
  };
}

export function maximumEstimate(
  status: SpendableBitcoin,
  quote: BidQuote,
  makerMaximum: BitcoinLockAmountEstimate | null,
): BitcoinLockAmountEstimate | null {
  const walletMaximum = walletMaximumEstimate(status);
  if (walletMaximum == null) {
    return null;
  }
  if (walletMaximum.lock_sats <= quote.max_quantity) {
    return walletMaximum;
  }
  if (makerMaximum?.lock_sats !== quote.max_quantity) {
    return null;
  }

  return makerMaximum.entered_sats <= walletMaximum.entered_sats
    ? makerMaximum
    : null;
}

export function fractionOfMaximum(
  maximumEnteredSats: number,
  percentage: 25 | 50 | 75,
): number {
  if (!Number.isSafeInteger(maximumEnteredSats) || maximumEnteredSats < 0) {
    throw new Error(
      "The maximum must be a non-negative integer satoshi amount",
    );
  }

  return Number((BigInt(maximumEnteredSats) * BigInt(percentage)) / 100n);
}

export function roundPresetSats(
  exactSats: number,
  minSats: number,
  maxSats: number,
): number {
  for (let decimals = 0; decimals <= 8; decimals++) {
    const step = 10 ** (8 - decimals);
    const rounded = Math.floor(exactSats / step) * step;
    if (
      rounded > BITCOIN_DUST_SATS &&
      Math.abs(rounded - exactSats) * 10 <= exactSats &&
      rounded >= minSats &&
      rounded <= maxSats
    ) {
      return rounded;
    }
  }
  return exactSats;
}

export function roundUpToThreeDigits(sats: number): number {
  let step = 1;
  while (Math.floor(sats / step) >= 1000) step *= 10;
  return Math.ceil(sats / step) * step;
}

export function amountEstimateIsValid(
  estimate: BitcoinLockAmountEstimate | null,
  quote: BidQuote,
  status: SpendableBitcoin,
): boolean {
  if (estimate == null) {
    return false;
  }

  return amountEstimateValidationError(estimate, quote, status) == null;
}

export function amountEstimateValidationError(
  estimate: BitcoinLockAmountEstimate,
  quote: BidQuote,
  status: SpendableBitcoin,
): string | null {
  if (estimate.entered_sats !== estimate.lock_sats + estimate.fee_sats) {
    return "The Bitcoin fee estimate is inconsistent. Enter the amount again.";
  }

  const walletMaximum = walletMaximumEstimate(status);
  if (walletMaximum == null) {
    return "The available Bitcoin balance could not be calculated.";
  }
  if (estimate.lock_sats < quote.min_quantity) {
    return "Amount is below the maker's minimum.";
  }
  if (estimate.lock_sats > quote.max_quantity) {
    return "Amount exceeds the maker's maximum.";
  }

  return null;
}

export function lockWithinWalletBudget(
  estimate: BitcoinLockAmountEstimate | null,
  status: SpendableBitcoin,
): boolean {
  return estimate != null && lockFitsWallet(estimate.lock_sats, status);
}

export function lockFitsWallet(
  lockSats: number,
  status: SpendableBitcoin,
): boolean {
  return status.max_giveable_sats > 0 && lockSats <= status.max_giveable_sats;
}

export function bitcoinDepositSats(
  enteredSats: number,
  status: BitcoinWalletStatus,
): number {
  return Math.max(0, enteredSats - (status.confirmed_sats + status.pending_sats));
}

export function websiteSwapFunded(
  estimate: BitcoinLockAmountEstimate,
  status: BitcoinWalletStatus,
  quote: BidQuote,
): boolean {
  return (
    bitcoinDepositSats(estimate.entered_sats, status) === 0 &&
    Math.min(estimate.lock_sats, status.max_giveable_sats) >=
      quote.min_quantity
  );
}

export function websiteDepositSats(
  estimate: BitcoinLockAmountEstimate,
  status: BitcoinWalletStatus,
  quote: BidQuote,
): number {
  if (websiteSwapFunded(estimate, status, quote)) return 0;
  const lockFee = estimate.fee_sats - (estimate.apollo_fee_sats ?? 0);
  return Math.max(
    bitcoinDepositSats(estimate.entered_sats, status),
    quote.min_quantity - status.max_giveable_sats + lockFee,
  );
}

export function bitcoinDepositUri(address: string, sats: number): string {
  const uri = `bitcoin:${address}`;
  return sats === 0 ? uri : `${uri}?amount=${formatSatsForBtcInput(sats)}`;
}
