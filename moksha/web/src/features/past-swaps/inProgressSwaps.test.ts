import type { ResumableSwap, WalletTransaction } from "gui-shared/models";
import { expect, it } from "vitest";
import { inProgressSwaps } from "./inProgressSwaps";

const LISTED_AT = "2026-01-01 0:00:10.0 +00:00:00";
const LISTED_MICROS = Date.parse("2026-01-01T00:00:10.000Z") * 1_000;

function listed(state_name: string) {
  return {
    type: "Ready",
    content: {
      swap_id: "swap",
      btc_amount: 1,
      xmr_amount: 2,
      state_name,
      updated_at: LISTED_AT,
    },
  } as unknown as ResumableSwap;
}

function recorded(state_name: string, entered_at_micros: number) {
  return {
    swap: {
      swap_id: "swap",
      btc_amount: 1,
      xmr_amount: 2,
      state_name,
      states: [{ entered_at_micros }],
    },
  } as unknown as WalletTransaction;
}

function shown(resumable: ResumableSwap, transaction: WalletTransaction) {
  const [swap] = inProgressSwaps({
    resumable: [resumable],
    transactions: [transaction],
    drivers: {},
    finished: [],
  });
  return [swap.state_name, swap.updated_at_micros];
}

it("shows the state and time of the wallet record when it is newer than the list", () => {
  const later = LISTED_MICROS + 5_000_000;
  expect(shown(listed("BtcLocked"), recorded("XmrLocked", later))).toEqual([
    "XmrLocked",
    later,
  ]);
});

it("shows the state and time of the list when it is newer than the wallet record", () => {
  const earlier = LISTED_MICROS - 5_000_000;
  expect(shown(listed("XmrLocked"), recorded("BtcLocked", earlier))).toEqual([
    "XmrLocked",
    LISTED_MICROS,
  ]);
});
