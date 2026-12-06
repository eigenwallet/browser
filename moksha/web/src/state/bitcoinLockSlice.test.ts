// @vitest-environment jsdom
import {
  type BitcoinLockAmountEstimate,
  BitcoinLockEstimatePurpose,
} from "gui-shared/models";
import { describe, expect, it } from "vitest";
import { engineEvent } from "@/protocol/engineEvent";
import { walletUiStateReceived } from "@/protocol/walletUiProtocol";
import {
  bitcoinLockEstimateFailed,
  bitcoinLockEstimateRequested,
  bitcoinLockEstimateSucceeded,
  bitcoinLockSlice,
  bitcoinQuickAmountSelected,
  sameEstimateInput,
  selectBitcoinLockEstimateInputs,
  setBitcoinAmountInput,
  bitcoinLockEstimateWanted,
} from "./bitcoinLockSlice";
import { extensionReconnected } from "./engineSlice";
import { engineQueriesStopped } from "./engineQueriesSlice";
import { widgetSnapshot } from "./widgetSnapshot";
import { store } from "./store";
import { walletReady } from "./walletSlice";

const reduce = bitcoinLockSlice.reducer;
const Entered = BitcoinLockEstimatePurpose.Entered;

const estimate: BitcoinLockAmountEstimate = {
  query_id: "query",
  purpose: BitcoinLockEstimatePurpose.Half,
  entered_sats: 50_000,
  lock_sats: 49_000,
  fee_sats: 1_000,
};

describe("bitcoinLockSlice", () => {
  it("ignores a Bitcoin fee estimate superseded by a newer query", () => {
    let state = reduce(
      undefined,
      bitcoinLockEstimateRequested({
        purpose: Entered,
        request_id: "new-query",
      }),
    );
    state = reduce(
      state,
      estimateEvent({
        query_id: "old-query",
        purpose: Entered,
        entered_sats: 100_000,
        lock_sats: 99_000,
        fee_sats: 1_000,
      }),
    );

    expect(state.bitcoinLockEstimates[Entered]).toBeUndefined();
    expect(state.bitcoinLockEstimateStatus[Entered]).toMatchObject({
      type: "pending",
      request_id: "new-query",
    });
  });

  it("keeps the estimate and the status of each purpose apart", () => {
    let state = reduce(
      undefined,
      bitcoinLockEstimateRequested({ purpose: Entered, request_id: "entered" }),
    );
    state = reduce(
      state,
      bitcoinLockEstimateRequested({
        purpose: estimate.purpose,
        request_id: estimate.query_id,
      }),
    );
    state = reduce(state, estimateEvent(estimate));
    state = reduce(
      state,
      bitcoinLockEstimateSucceeded({
        purpose: estimate.purpose,
        request_id: estimate.query_id,
      }),
    );
    state = reduce(
      state,
      bitcoinLockEstimateFailed({
        purpose: Entered,
        request_id: "entered",
        error: "no UTXOs",
      }),
    );

    expect(state.bitcoinLockEstimates).toEqual({
      [estimate.purpose]: estimate,
    });
    expect(state.bitcoinLockEstimateStatus[estimate.purpose]).toEqual({
      type: "ready",
    });
    expect(state.bitcoinLockEstimateStatus[Entered]).toEqual({
      type: "failed",
      error: "no UTXOs",
    });
  });

  it("drops the amount selection when the wallet changes or reports a new status", () => {
    const selected = reduce(
      undefined,
      bitcoinQuickAmountSelected({ input: "0.0005", estimate }),
    );
    expect(selected.selectedBitcoinLockAmount).toEqual(estimate);
    const status = engineEvent({
      channelName: "BitcoinWalletStatus",
      event: {
        confirmed_sats: 10,
        pending_sats: 0,
        max_giveable_sats: 8,
        max_giveable_fee_sats: 2,
        chain_height: 42,
        address: "wallet-address",
      },
    });

    const otherWallet = walletReady({
      fingerprint: "other-wallet",
      address: "other-address",
      network: "testnet",
      peer_id: "other-peer",
    });

    for (const reset of [status, otherWallet, extensionReconnected()]) {
      const state = reduce(selected, reset);
      expect(state.bitcoinAmountInput).toBe("0.0005");
      expect(state.selectedBitcoinLockAmount).toBeNull();
      expect(state.bitcoinLockEstimates).toEqual({});
    }
  });

  it("forgets a selection when the person types, and fails each query when the engine stops", () => {
    let state = reduce(
      undefined,
      bitcoinQuickAmountSelected({ input: "0.0005", estimate }),
    );
    state = reduce(state, setBitcoinAmountInput("0.0006"));
    expect(state.bitcoinAmountInput).toBe("0.0006");
    expect(state.selectedBitcoinLockAmount).toBeNull();

    state = reduce(state, engineQueriesStopped("The engine stopped"));
    for (const purpose of Object.values(BitcoinLockEstimatePurpose))
      expect(state.bitcoinLockEstimateStatus[purpose]).toEqual({
        type: "failed",
        error: "The engine stopped",
      });
  });
});

it("gives a widget none of the amount of the wallet", () => {
  store.dispatch(setBitcoinAmountInput("0.0123"));
  const snapshot = widgetSnapshot(store.getState(), {
    makerPeer: "maker-peer",
    ownsSwap: () => true,
    walletToken: () => "token",
    bitcoinRevision: () => 1,
  });

  expect(snapshot).not.toHaveProperty("bitcoinLock");
  expect(JSON.stringify(snapshot)).not.toContain("0.0123");
});

it("gives a wallet tab the background page's amount", () => {
  const owner = reduce(
    undefined,
    bitcoinQuickAmountSelected({ input: "0.0005", estimate }),
  );

  store.dispatch(
    walletUiStateReceived({ bitcoinLock: JSON.parse(JSON.stringify(owner)) }),
  );

  expect(store.getState().bitcoinLock).toEqual(owner);
});

function estimateEvent(event: BitcoinLockAmountEstimate) {
  return engineEvent({ channelName: "BitcoinLockAmountEstimate", event });
}

it("keeps the input of the last estimate of each purpose until the estimates are cleared", () => {
  const entered = {
    type: "Entered",
    content: { entered_sats: 5_000 },
  } as const;
  let state = bitcoinLockSlice.reducer(
    undefined,
    bitcoinLockEstimateWanted({
      purpose: BitcoinLockEstimatePurpose.Entered,
      input: entered,
    }),
  );
  const inputs = () =>
    selectBitcoinLockEstimateInputs({ bitcoinLock: state });

  expect(
    sameEstimateInput(inputs()[BitcoinLockEstimatePurpose.Entered], entered),
  ).toBe(true);
  expect(
    sameEstimateInput(inputs()[BitcoinLockEstimatePurpose.Entered], {
      type: "Locked",
      content: { lock_sats: 5_000 },
    }),
  ).toBe(false);
  expect(inputs()[BitcoinLockEstimatePurpose.Max]).toBeUndefined();

  state = bitcoinLockSlice.reducer(
    state,
    walletReady({
      fingerprint: "other",
      address: "tb1qother",
      network: "testnet",
      peer_id: "peer",
    }),
  );
  expect(inputs()).toEqual({});
});
