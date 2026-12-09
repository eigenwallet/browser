import { describe, expect, it } from "vitest";
import {
  BitcoinLockEstimatePurpose,
  type BidQuote,
  type BitcoinLockAmountEstimate,
  type BitcoinWalletStatus,
} from "gui-shared/models";
import { minimumLockSats } from "./swapAmount";
import { swapSetupModel, type SwapSetupInputs } from "./swapSetupModel";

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

function inputs(overrides: Partial<SwapSetupInputs> = {}): SwapSetupInputs {
  return {
    quote,
    walletStatus: wallet,
    bitcoinAmountInput: "",
    selectedAmount: null,
    estimates: {},
    enteredEstimateStatus: { type: "idle" },
    moneroAddress: "",
    isWidget: false,
    ...overrides,
  };
}

const entered = estimate(BitcoinLockEstimatePurpose.Entered, 50_000, 49_000);

describe("swapSetupModel", () => {
  it("uses the estimate of exactly the typed amount and what it receives", () => {
    const model = swapSetupModel(
      inputs({
        bitcoinAmountInput: "0.0005",
        estimates: { [BitcoinLockEstimatePurpose.Entered]: entered },
        moneroAddress: "4address",
      }),
    );

    expect(model.enteredSats).toBe(50_000);
    expect(model.amountEstimate).toBe(entered);
    expect(model.amountValidationError).toBeNull();
    expect(model.amountIsValid).toBe(true);
    expect(model.swapIsValid).toBe(true);
    expect(model.estimatedReceivePiconero).toBe(49_000_000_000_000);
  });

  it("prefers a selected quick amount and ignores an estimate of another amount", () => {
    const selected = estimate(BitcoinLockEstimatePurpose.Max, 50_000, 49_500);
    const other = estimate(BitcoinLockEstimatePurpose.Entered, 60_000, 59_000);

    expect(
      swapSetupModel(
        inputs({
          bitcoinAmountInput: "0.0005",
          selectedAmount: selected,
          estimates: { [BitcoinLockEstimatePurpose.Entered]: entered },
        }),
      ).amountEstimate,
    ).toBe(selected);
    expect(
      swapSetupModel(
        inputs({
          bitcoinAmountInput: "0.0005",
          estimates: { [BitcoinLockEstimatePurpose.Entered]: other },
        }),
      ).amountEstimate,
    ).toBeNull();
  });

  it.each([
    ["", { type: "idle" }, null, false],
    ["0.000000001", { type: "idle" }, "Enter a plain BTC amount", false],
    ["0.000005", { type: "idle" }, "Enter more than the Bitcoin dust", false],
    [
      "0.0005",
      { type: "failed", error: "The wallet is syncing" },
      "Could not estimate Bitcoin fees.",
      false,
    ],
    ["0.0005", { type: "pending" }, null, true],
  ] as const)(
    "explains the amount %s with the estimate %o",
    (bitcoinAmountInput, status, error, pending) => {
      const model = swapSetupModel(
        inputs({
          bitcoinAmountInput,
          enteredEstimateStatus:
            status as SwapSetupInputs["enteredEstimateStatus"],
        }),
      );

      if (error === null) expect(model.amountValidationError).toBeNull();
      else expect(model.amountValidationError).toContain(error);
      expect(model.amountEstimateIsPending).toBe(pending);
      expect(model.amountIsValid).toBe(false);
    },
  );

  it.each([
    [quote.min_quantity, "too small for the maker's minimum plus the Bitcoin"],
    [0, "too small to pay the Bitcoin fees"],
  ] as const)(
    "names the bounds of an amount below the minimum total (maker minimum %i)",
    (minQuantity, error) => {
      const openQuote = { ...quote, min_quantity: minQuantity };
      const model = swapSetupModel(
        inputs({
          quote: openQuote,
          bitcoinAmountInput: "0.0002",
          estimates: {
            [BitcoinLockEstimatePurpose.Min]: estimate(
              BitcoinLockEstimatePurpose.Min,
              30_000,
              minimumLockSats(openQuote),
            ),
          },
          enteredEstimateStatus: {
            type: "failed",
            error:
              "The operation failed. Open the extension's logs for details.",
          },
        }),
      );

      expect(model.amountValidationError).toContain(error);
      expect(model.amountEstimateError).toBeNull();
      expect(model.amountIsValid).toBe(false);
    },
  );

  it("needs a Monero address only outside the widget", () => {
    const amount = {
      bitcoinAmountInput: "0.0005",
      estimates: { [BitcoinLockEstimatePurpose.Entered]: entered },
    };

    expect(swapSetupModel(inputs(amount)).swapIsValid).toBe(false);
    expect(
      swapSetupModel(inputs({ ...amount, isWidget: true })).swapIsValid,
    ).toBe(true);
  });

  it("rounds the fraction presets of the maker's maximum", () => {
    const maximum = estimate(BitcoinLockEstimatePurpose.Max, 101_000, 100_000);
    const model = swapSetupModel(
      inputs({ estimates: { [BitcoinLockEstimatePurpose.Max]: maximum } }),
    );

    expect(model.makerMaximum).toBe(maximum);
    expect(
      model.fractionEstimates.map(({ testId, expectedEntered }) => [
        testId,
        expectedEntered,
      ]),
    ).toEqual([
      ["swap-amount-25", 25_000],
      ["swap-amount-50", 50_000],
      ["swap-amount-75", 70_000],
    ]);
  });

  it("rounds the minimum up only while it stays below the maker's maximum", () => {
    const minimumSats = (maximumLock: number) =>
      swapSetupModel(
        inputs({
          quote: { ...quote, max_quantity: maximumLock },
          estimates: {
            [BitcoinLockEstimatePurpose.Min]: estimate(
              BitcoinLockEstimatePurpose.Min,
              11_234,
              10_000,
            ),
            [BitcoinLockEstimatePurpose.Max]: estimate(
              BitcoinLockEstimatePurpose.Max,
              maximumLock + 1_234,
              maximumLock,
            ),
          },
        }),
      ).minimumSats;

    expect(minimumSats(100_000)).toBe(16_200);
    expect(
      swapSetupModel(
        inputs({
          estimates: {
            [BitcoinLockEstimatePurpose.Min]: estimate(
              BitcoinLockEstimatePurpose.Min,
              11_234,
              10_000,
            ),
          },
        }),
      ).minimumSats,
    ).toBeNull();
    expect(minimumSats(10_050)).toBe(11_284);
  });

  it("starts an empty field at the wallet maximum, or at the maker's minimum for an empty wallet", () => {
    const minimum = estimate(BitcoinLockEstimatePurpose.Min, 11_000, 10_000);
    const maximum = estimate(BitcoinLockEstimatePurpose.Max, 101_000, 100_000);
    const estimates = {
      [BitcoinLockEstimatePurpose.Min]: minimum,
      [BitcoinLockEstimatePurpose.Max]: maximum,
    };

    expect(swapSetupModel(inputs({ estimates })).defaultEstimate).toBe(maximum);
    expect(
      swapSetupModel(
        inputs({
          estimates,
          walletStatus: {
            ...wallet,
            max_giveable_sats: 0,
            max_giveable_fee_sats: 0,
          },
        }),
      ).defaultEstimate,
    ).toBe(minimum);
    expect(
      swapSetupModel(inputs({ estimates, walletStatus: null })).defaultEstimate,
    ).toBeNull();
  });
});
