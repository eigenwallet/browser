// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";
import { BitcoinLockEstimatePurpose } from "gui-shared/models";
import { store } from "./store";
import { extensionSnapshot, extensionSnapshotReceived } from "./extensionProtocol";
import {
  bitcoinLockEstimateReceived,
  bitcoinLockEstimateRequested,
  bitcoinQuickAmountSelected,
  bitcoinWalletStatusReceived,
  walletReady,
} from "./browserTakerSlice";

const bitcoin = {
  confirmed_sats: 200_000,
  pending_sats: 0,
  max_giveable_sats: 199_000,
  max_giveable_fee_sats: 1_000,
  chain_height: 100,
  address: "test-wallet-address",
};
const estimate = {
  query_id: "old-estimate",
  purpose: BitcoinLockEstimatePurpose.Entered,
  entered_sats: 120_000,
  lock_sats: 119_000,
  fee_sats: 1_000,
};

beforeEach(() => {
  store.dispatch(walletReady({
    fingerprint: "test-wallet",
    network: "testnet",
    address: bitcoin.address,
    peer_id: "test-peer",
  }));
  store.dispatch(bitcoinWalletStatusReceived(bitcoin));
  store.dispatch(bitcoinQuickAmountSelected({ input: "0.0012", estimate }));
  store.dispatch(bitcoinLockEstimateRequested({ purpose: estimate.purpose, request_id: estimate.query_id }));
  store.dispatch(bitcoinLockEstimateReceived(estimate));
});

it("invalidates a website's selected fee estimate when extension wallet status changes", () => {
  const snapshot = extensionSnapshot(store.getState());
  snapshot.browserTaker.bitcoin = { ...bitcoin, max_giveable_sats: 198_000, max_giveable_fee_sats: 2_000 };
  store.dispatch(extensionSnapshotReceived(snapshot));
  const state = store.getState().browserTaker;
  expect(state.bitcoinAmountInput).toBe("0.0012");
  expect(state.selectedBitcoinLockAmount).toBeNull();
  expect(state.bitcoinLockEstimates).toEqual({});
  expect(state.bitcoinLockEstimateStatus[estimate.purpose]).toEqual({ type: "idle" });
  store.dispatch(bitcoinLockEstimateReceived(estimate));
  expect(store.getState().browserTaker.bitcoinLockEstimates).toEqual({});
});

it("preserves fee estimates and wallet identity during unrelated status pushes", () => {
  const previous = store.getState().browserTaker;
  const snapshot = JSON.parse(JSON.stringify(extensionSnapshot(store.getState())));
  snapshot.browserTaker.captchaError = "unrelated";
  store.dispatch(extensionSnapshotReceived(snapshot));
  const state = store.getState().browserTaker;
  expect(state.bitcoin).toBe(previous.bitcoin);
  expect(state.selectedBitcoinLockAmount).toEqual(estimate);
  expect(state.bitcoinLockEstimates[estimate.purpose]).toEqual(estimate);
});
