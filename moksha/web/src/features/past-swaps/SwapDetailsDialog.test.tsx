import {
  BobStateName,
  type LockBitcoinDetails,
  type WalletTransactionSwap,
} from "gui-shared/models";
import { expect, it, vi } from "vitest";
import { runningSwapPrivateDetails } from "./SwapDetailsDialog";

const host = vi.hoisted(() => ({ usesExtension: false }));
vi.mock("@/engine-client/extensionTransport", () => ({
  get usesExtension() {
    return host.usesExtension;
  },
}));
const stored = {
  monero_receive_address: "4stored",
  states: [BobStateName.Started, BobStateName.BtcLocked].map(
    (state_name, index) => ({ state_name, entered_at_micros: 1_000 + index }),
  ),
} as WalletTransactionSwap;
const approved = {
  swap_id: "swap",
  monero_receive_pool: [{ address: "4approved", percentage: 1, label: "" }],
} as LockBitcoinDetails;

it("takes the private details from the wallet only", () => {
  expect(runningSwapPrivateDetails(approved, null)).toEqual({
    moneroReceiveAddress: "4approved",
  });
  expect(runningSwapPrivateDetails(null, stored)).toEqual({
    moneroReceiveAddress: "4stored",
    progress: { states: stored.states, running: true },
  });
  expect(runningSwapPrivateDetails(null, null)).toEqual({
    moneroReceiveAddress: null,
  });
  expect(
    runningSwapPrivateDetails(null, { ...stored, finished_at_micros: 9 })
      .progress?.running,
  ).toBe(false);
  expect(() =>
    runningSwapPrivateDetails({ ...approved, monero_receive_pool: [] }, null),
  ).toThrow("0 Monero receive addresses, not one");

  host.usesExtension = true;
  expect(runningSwapPrivateDetails(approved, stored)).toEqual({});
  host.usesExtension = false;
});
