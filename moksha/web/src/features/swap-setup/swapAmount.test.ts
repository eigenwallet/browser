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
  bitcoinDepositSats,
  bitcoinDepositUri,
  formatSatsForBtcInput,
  fractionOfMaximum,
  maximumEstimate,
  parseBtcToSats,
  roundPresetSats,
  roundUpToThreeDigits,
  scheduleDefaultAmount,
  websiteDepositSats,
  websiteSwapFunded,
} from "./swapAmount";

describe("minimum amount after clearing the input", () => {
  afterEach(() => vi.useRealTimers());

  it("still supplies the initial minimum immediately", () => {
    const selectMinimum = vi.fn();
    scheduleDefaultAmount(null, selectMinimum);
    expect(selectMinimum).toHaveBeenCalledOnce();
  });

  it("leaves cleared input empty for ten seconds, cancels on cleanup, and gives each clear its own ten seconds", () => {
    vi.useFakeTimers();
    const selectMinimum = vi.fn();
    const cleanup = scheduleDefaultAmount(Date.now(), selectMinimum);
    vi.advanceTimersByTime(5_000);
    cleanup?.();
    vi.advanceTimersByTime(10_000);
    expect(selectMinimum).not.toHaveBeenCalled();

    scheduleDefaultAmount(Date.now(), selectMinimum);
    vi.advanceTimersByTime(9_999);
    expect(selectMinimum).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(selectMinimum).toHaveBeenCalledOnce();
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

const emptyWallet: BitcoinWalletStatus = {
  ...wallet,
  confirmed_sats: 0,
  pending_sats: 0,
  max_giveable_sats: 0,
  max_giveable_fee_sats: 0,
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
    ["0.000000001", null],
    ["1e-8", null],
    ["+1", null],
    ["-1", null],
    [".1", null],
    ["1.", null],
    [" 1", null],
  ] as const)("parses BTC input %s as %s", (input, sats) => {
    expect(parseBtcToSats(input)).toBe(sats);
  });

  it.each([
    [1, "0.00000001"],
    [7_000_000, "0.07"],
    [70_000_000, "0.7"],
    [435_000_000, "4.35"],
    [123_456_789, "1.23456789"],
  ])("formats %s sats as the plain BTC decimal %s", (sats, input) => {
    expect(formatSatsForBtcInput(sats)).toBe(input);
  });
});

describe("fee-inclusive swap amounts", () => {
  it("accepts an amount above the wallet balance, or funded only by the pending balance", () => {
    const pendingWallet = {
      ...wallet,
      confirmed_sats: 0,
      pending_sats: 151_000,
    };
    for (const status of [emptyWallet, pendingWallet]) {
      expect(
        amountEstimateValidationError(
          estimate(BitcoinLockEstimatePurpose.Entered, 11_000, 10_000),
          quote,
          status,
        ),
      ).toBeNull();
    }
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
  const target = estimate(BitcoinLockEstimatePurpose.Entered, 50_000, 49_000);
  const holding = (balance: number, giveable: number): BitcoinWalletStatus => ({
    ...wallet,
    confirmed_sats: balance,
    max_giveable_sats: giveable,
    max_giveable_fee_sats: balance - giveable,
  });

  it.each([
    ["an empty wallet deposits the whole total", emptyWallet, 50_000],
    ["a partly funded wallet deposits the shortfall", holding(31_000, 30_000), 19_000],
    ["a wallet with the total deposits nothing", holding(50_000, 48_500), 0],
    ["a wallet with more deposits nothing", wallet, 0],
  ] as const)("%s", (_name, status, depositSats) => {
    expect(bitcoinDepositSats(target.entered_sats, status)).toBe(depositSats);
  });

  it("counts pending coins as held", () => {
    const pending = { ...emptyWallet, pending_sats: 50_000 };
    expect(bitcoinDepositSats(50_000, pending)).toBe(0);
  });

  it("starts a swap when the wallet holds the total, also with a higher real fee", () => {
    const entered = estimate(BitcoinLockEstimatePurpose.Entered, 300_000, 282_105);

    expect(bitcoinDepositSats(300_000, holding(300_000, 282_000))).toBe(0);
    expect(websiteSwapFunded(entered, holding(300_000, 282_000), quote)).toBe(true);
    expect(websiteSwapFunded(entered, holding(299_999, 281_999), quote)).toBe(false);
  });

  it("asks for what the maker's minimum still needs when the balance covers the total", () => {
    expect(websiteSwapFunded(target, holding(50_000, 9_000), quote)).toBe(false);
    expect(websiteDepositSats(target, holding(50_000, 9_000), quote)).toBe(2_000);
    expect(websiteDepositSats(target, holding(31_000, 30_000), quote)).toBe(19_000);
    expect(websiteDepositSats(target, holding(50_000, 48_500), quote)).toBe(0);
  });

  it("asks in one step for the minimum and the fee of the new coin", () => {
    const entered = estimate(BitcoinLockEstimatePurpose.Entered, 11_213, 10_000);
    const twoCoins = holding(11_300, 9_400);
    const deposit = websiteDepositSats(entered, twoCoins, quote);
    expect(deposit).toBe(1_813);

    const threeCoins = holding(11_300 + deposit, 11_300 + deposit - 2_580);
    expect(websiteSwapFunded(entered, threeCoins, quote)).toBe(true);
  });

  it("does not call a lock covered that is a fee short of the giveable amount", () => {
    expect(lockWithinWalletBudget(target, holding(50_000, 48_500))).toBe(false);
  });

  it("waits for the estimate before calling the lock covered", () => {
    expect(lockWithinWalletBudget(null, wallet)).toBe(false);
  });
});

describe("bitcoinDepositUri", () => {
  it("writes the amount as a plain BTC decimal, and leaves it out once nothing is left to deposit", () => {
    expect(bitcoinDepositUri("tb1qwallet", 70_000_000)).toBe(
      "bitcoin:tb1qwallet?amount=0.7",
    );
    expect(bitcoinDepositUri("tb1qwallet", 0)).toBe("bitcoin:tb1qwallet");
  });
});

describe("roundUpToThreeDigits", () => {
  it.each([
    [104_187, 105_000],
    [1_234_567, 1_240_000],
    [100_001_000, 101_000_000],
    [105_000, 105_000],
    [999, 999],
  ])("rounds %i sats up to %i sats", (sats, rounded) => {
    expect(roundUpToThreeDigits(sats)).toBe(rounded);
  });
});

describe("roundPresetSats", () => {
  const min = 101_000;
  const max = 100_001_000;

  it("drops the network fee from a round maximum", () => {
    expect(roundPresetSats(100_001_000, min, max)).toBe(100_000_000);
  });

  it("keeps few decimals for fractions of the maximum", () => {
    expect(roundPresetSats(500_303, min, 2_001_212)).toBe(500_000);
    expect(roundPresetSats(25_000_250, min, max)).toBe(25_000_000);
  });

  it("stays above the minimum", () => {
    expect(roundPresetSats(101_500, min, max)).toBe(101_000);
  });
});
