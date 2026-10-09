import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BitcoinLockEstimatePurpose,
  type BidQuote,
  type BitcoinLockAmountEstimate,
  type BitcoinWalletStatus,
} from "gui-shared/models";
import {
  amountEstimateIsValid,
  amountEstimateValidationError,
  lockWithinWalletBudget,
  bitcoinDepositRange,
  bitcoinDepositSats,
  bitcoinDepositUri,
  formatSatsForBtcInput,
  fractionOfMaximum,
  maximumEstimate,
  parseBtcToSats,
  roundPresetSats,
  scheduleDefaultAmount,
} from "./swapAmount";

describe("minimum amount after clearing the input", () => {
  afterEach(() => vi.useRealTimers());

  it("still supplies the initial minimum immediately", () => {
    const selectMinimum = vi.fn();
    scheduleDefaultAmount(null, selectMinimum);
    expect(selectMinimum).toHaveBeenCalledOnce();
  });

  it("leaves cleared input empty for ten seconds", () => {
    vi.useFakeTimers();
    const selectMinimum = vi.fn();
    scheduleDefaultAmount(Date.now(), selectMinimum);
    vi.advanceTimersByTime(9_999);
    expect(selectMinimum).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(selectMinimum).toHaveBeenCalledOnce();
  });

  it("cancels the reset when typing, choosing an amount, or unmounting cleans up the effect", () => {
    vi.useFakeTimers();
    const selectMinimum = vi.fn();
    const cleanup = scheduleDefaultAmount(Date.now(), selectMinimum);
    vi.advanceTimersByTime(5_000);
    cleanup?.();
    vi.advanceTimersByTime(10_000);
    expect(selectMinimum).not.toHaveBeenCalled();
  });

  it("keeps the original deadline when a fee estimate refreshes", () => {
    vi.useFakeTimers();
    const clearedAt = Date.now();
    const staleMinimum = vi.fn();
    const currentMinimum = vi.fn();
    const cleanup = scheduleDefaultAmount(clearedAt, staleMinimum);
    vi.advanceTimersByTime(6_000);
    cleanup?.();
    scheduleDefaultAmount(clearedAt, currentMinimum);
    vi.advanceTimersByTime(3_999);
    expect(currentMinimum).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(currentMinimum).toHaveBeenCalledOnce();
    expect(staleMinimum).not.toHaveBeenCalled();
  });

  it("gives each subsequent clear its own ten seconds", () => {
    vi.useFakeTimers();
    const selectMinimum = vi.fn();
    const cleanup = scheduleDefaultAmount(Date.now(), selectMinimum);
    vi.advanceTimersByTime(5_000);
    cleanup?.();
    scheduleDefaultAmount(Date.now(), selectMinimum);
    vi.advanceTimersByTime(9_999);
    expect(selectMinimum).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(selectMinimum).toHaveBeenCalledOnce();
  });
});

const quote: BidQuote = {
  price: 1_000,
  min_quantity: 10_000,
  max_quantity: 100_000,
  refund_policy: { type: "FullRefund" },
};

const wallet: BitcoinWalletStatus = {
  confirmed_sats: 151_000,
  pending_sats: 0,
  max_giveable_sats: 150_000,
  max_giveable_fee_sats: 1_000,
  chain_height: 42,
  address: "tb1qwallet",
};

function estimate(
  purpose: BitcoinLockEstimatePurpose,
  entered_sats: number,
  lock_sats: number,
): BitcoinLockAmountEstimate {
  return {
    query_id: `${purpose}-query`,
    purpose,
    entered_sats,
    lock_sats,
    fee_sats: entered_sats - lock_sats,
  };
}

describe("BTC input parsing", () => {
  it.each([
    ["0.1", 10_000_000],
    ["0.07", 7_000_000],
    ["4.35", 435_000_000],
    ["0.00000001", 1],
  ])("parses %s exactly as integer sats", (input, sats) => {
    expect(parseBtcToSats(input)).toBe(sats);
  });

  it.each(["0.000000001", "1e-8", "+1", "-1", ".1", "1.", " 1"])(
    "refuses non-plain or over-precise input %s",
    (input) => expect(parseBtcToSats(input)).toBeNull(),
  );

  it("formats editable BTC values with exact integer quotient and remainder", () => {
    expect(formatSatsForBtcInput(1)).toBe("0.00000001");
    expect(formatSatsForBtcInput(7_000_000)).toBe("0.07");
    expect(formatSatsForBtcInput(435_000_000)).toBe("4.35");
  });
});

describe("fee-inclusive swap amounts", () => {
  it("validates maker bounds against the lock rather than the entered total", () => {
    expect(
      amountEstimateIsValid(
        estimate(BitcoinLockEstimatePurpose.Entered, 10_500, 9_500),
        quote,
        wallet,
      ),
    ).toBe(false);
    expect(
      amountEstimateIsValid(
        estimate(BitcoinLockEstimatePurpose.Entered, 11_000, 10_000),
        quote,
        wallet,
      ),
    ).toBe(true);
  });

  it("no longer rejects an amount merely for exceeding the wallet balance", () => {
    const emptyWallet = {
      ...wallet,
      confirmed_sats: 0,
      pending_sats: 0,
      max_giveable_sats: 0,
      max_giveable_fee_sats: 0,
    };
    expect(
      amountEstimateValidationError(
        estimate(BitcoinLockEstimatePurpose.Entered, 11_000, 10_000),
        quote,
        emptyWallet,
      ),
    ).toBeNull();
  });

  it("still reports an uncomputable wallet maximum", () => {
    const brokenWallet = {
      ...wallet,
      max_giveable_sats: Number.MAX_SAFE_INTEGER,
      max_giveable_fee_sats: 1,
    };
    expect(
      amountEstimateValidationError(
        estimate(BitcoinLockEstimatePurpose.Entered, 11_000, 10_000),
        quote,
        brokenWallet,
      ),
    ).toBe("The available Bitcoin balance could not be calculated.");
  });

  it("explains each completed estimate constraint", () => {
    expect(
      amountEstimateValidationError(
        estimate(BitcoinLockEstimatePurpose.Entered, 152_000, 151_000),
        quote,
        wallet,
      ),
    ).toBe("Amount exceeds the maker's maximum.");
    expect(
      amountEstimateValidationError(
        estimate(BitcoinLockEstimatePurpose.Entered, 10_500, 9_500),
        quote,
        wallet,
      ),
    ).toBe("Amount is below the maker's minimum.");
    expect(
      amountEstimateValidationError(
        estimate(BitcoinLockEstimatePurpose.Entered, 102_000, 101_000),
        quote,
        wallet,
      ),
    ).toBe("Amount exceeds the maker's maximum.");
    expect(
      amountEstimateValidationError(
        estimate(BitcoinLockEstimatePurpose.Entered, 11_000, 10_000),
        quote,
        wallet,
      ),
    ).toBeNull();
  });

  it("accepts an estimate funded only by the pending balance", () => {
    const pendingWallet = {
      ...wallet,
      confirmed_sats: 0,
      pending_sats: 151_000,
    };

    expect(
      amountEstimateValidationError(
        estimate(BitcoinLockEstimatePurpose.Entered, 11_000, 10_000),
        quote,
        pendingWallet,
      ),
    ).toBeNull();
  });

  it("uses the maker maximum when it is below the wallet maximum", () => {
    const makerMaximum = estimate(
      BitcoinLockEstimatePurpose.Max,
      101_000,
      100_000,
    );
    expect(maximumEstimate(wallet, quote, makerMaximum)).toEqual(makerMaximum);
  });

  it("uses the exact wallet max pair when the wallet is the cap", () => {
    const largerQuote = { ...quote, max_quantity: 200_000 };
    expect(maximumEstimate(wallet, largerQuote, null)).toMatchObject({
      entered_sats: 151_000,
      lock_sats: 150_000,
      fee_sats: 1_000,
    });
  });

  it("floors percentages with integer arithmetic and leaves sub-minimum results invalid", () => {
    expect(fractionOfMaximum(101_003, 25)).toBe(25_250);
    const belowMinimum = estimate(
      BitcoinLockEstimatePurpose.Quarter,
      9_999,
      8_999,
    );
    expect(amountEstimateIsValid(belowMinimum, quote, wallet)).toBe(false);
  });
});

describe("over-balance deposit amounts", () => {
  const emptyWallet: BitcoinWalletStatus = {
    ...wallet,
    confirmed_sats: 0,
    pending_sats: 0,
    max_giveable_sats: 0,
    max_giveable_fee_sats: 0,
  };
  const partialWallet: BitcoinWalletStatus = {
    ...wallet,
    confirmed_sats: 30_000,
    pending_sats: 0,
    max_giveable_sats: 30_000,
    max_giveable_fee_sats: 1_000,
  };
  const target = estimate(BitcoinLockEstimatePurpose.Entered, 50_000, 49_000);

  it("asks an empty wallet to deposit the whole fee-inclusive amount", () => {
    expect(lockWithinWalletBudget(target, emptyWallet)).toBe(false);
    expect(bitcoinDepositSats(50_000, emptyWallet)).toBe(50_000);
  });

  it("does not treat an empty wallet's hypothetical fee as held balance", () => {
    const emptyWalletWithEstimatedFee = {
      ...emptyWallet,
      max_giveable_fee_sats: 1_200,
    };
    const tiny = estimate(BitcoinLockEstimatePurpose.Entered, 1_200, 600);

    expect(lockWithinWalletBudget(tiny, emptyWalletWithEstimatedFee)).toBe(
      false,
    );
    expect(bitcoinDepositSats(1_200, emptyWalletWithEstimatedFee)).toBe(1_200);
  });

  it("asks a partly funded wallet for only the shortfall", () => {
    expect(lockWithinWalletBudget(target, partialWallet)).toBe(false);
    expect(bitcoinDepositSats(50_000, partialWallet)).toBe(20_000);
  });

  it("needs no deposit once the lock fits what the wallet can give", () => {
    expect(lockWithinWalletBudget(target, wallet)).toBe(true);
    expect(bitcoinDepositSats(50_000, wallet)).toBe(0);
  });

  it("is not covered while the lock is a fee short of the giveable amount", () => {
    const shortWallet: BitcoinWalletStatus = {
      ...wallet,
      confirmed_sats: 50_000,
      max_giveable_sats: 48_500,
      max_giveable_fee_sats: 1_500,
    };

    expect(lockWithinWalletBudget(target, shortWallet)).toBe(false);
  });

  it("waits for the estimate before calling the lock covered", () => {
    expect(lockWithinWalletBudget(null, wallet)).toBe(false);
  });
});

describe("bitcoinDepositUri", () => {
  it("writes the amount as a plain BTC decimal without trailing zeros", () => {
    expect(formatSatsForBtcInput(70_000_000)).toBe("0.7");
    expect(formatSatsForBtcInput(123_456_789)).toBe("1.23456789");
    expect(bitcoinDepositUri("tb1qwallet", 70_000_000)).toBe(
      "bitcoin:tb1qwallet?amount=0.7",
    );
  });

  it("leaves the amount out once nothing is left to deposit", () => {
    expect(bitcoinDepositUri("tb1qwallet", 0)).toBe("bitcoin:tb1qwallet");
  });
});

describe("bitcoinDepositRange", () => {
  const empty: BitcoinWalletStatus = {
    ...wallet,
    confirmed_sats: 0,
    max_giveable_sats: 0,
  };
  const minEstimate = estimate(BitcoinLockEstimatePurpose.Min, 11_000, 10_000);
  const maxEstimate = estimate(
    BitcoinLockEstimatePurpose.Max,
    101_000,
    100_000,
  );

  it("spans the fee-inclusive maker bounds for an empty wallet", () => {
    expect(bitcoinDepositRange(empty, quote, minEstimate, maxEstimate)).toEqual(
      {
        minDepositSats: 11_000,
        maxDepositSats: 101_000,
      },
    );
  });

  it("subtracts what the wallet can already give, floored at zero", () => {
    const funded: BitcoinWalletStatus = {
      ...wallet,
      max_giveable_sats: 50_000,
    };
    expect(
      bitcoinDepositRange(funded, quote, minEstimate, maxEstimate),
    ).toEqual({
      minDepositSats: 0,
      maxDepositSats: 51_000,
    });
  });

  it("drops a bound whose estimate belongs to another quote", () => {
    const stale = estimate(BitcoinLockEstimatePurpose.Max, 201_000, 200_000);
    expect(bitcoinDepositRange(empty, quote, null, stale)).toEqual({
      minDepositSats: null,
      maxDepositSats: null,
    });
  });
});

describe("roundPresetSats", () => {
  const min = 101_000;
  const max = 100_001_000;

  it("drops the network fee from a round maximum", () => {
    expect(roundPresetSats(100_001_000, "down", min, max)).toBe(100_000_000);
  });

  it("keeps few decimals for fractions of the maximum", () => {
    expect(roundPresetSats(500_303, "down", min, 2_001_212)).toBe(500_000);
    expect(roundPresetSats(25_000_250, "down", min, max)).toBe(25_000_000);
  });

  it("rounds the minimum up only as far as a tenth of it", () => {
    expect(roundPresetSats(101_000, "up", min, max)).toBe(110_000);
  });

  it("stays inside the maker limits", () => {
    expect(roundPresetSats(2_001_212, "down", min, 2_001_212)).toBe(2_000_000);
    expect(roundPresetSats(2_001_212, "up", min, 2_001_212)).toBe(2_001_212);
  });
});
