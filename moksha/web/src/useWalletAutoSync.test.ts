import { describe, expect, it } from "vitest";
import {
  DEPOSIT_AUTO_SYNC_INTERVAL_MS,
  FORM_AUTO_SYNC_INTERVAL_MS,
  nextAutoSyncDelay,
  type AutoSyncInput,
} from "./useWalletAutoSync";

const idleForm: AutoSyncInput = {
  depositOpen: false,
  walletReady: true,
  engineDied: false,
  operationInFlight: false,
  swapRunning: false,
  sinceLastSyncMs: null,
};

const idleDeposit: AutoSyncInput = { ...idleForm, depositOpen: true };

describe("nextAutoSyncDelay", () => {
  it("polls the form every three minutes and the deposit page every ninety seconds", () => {
    expect(FORM_AUTO_SYNC_INTERVAL_MS).toBe(180_000);
    expect(DEPOSIT_AUTO_SYNC_INTERVAL_MS).toBe(90_000);
    expect(nextAutoSyncDelay({ ...idleForm, sinceLastSyncMs: 0 })).toBe(
      FORM_AUTO_SYNC_INTERVAL_MS,
    );
    expect(nextAutoSyncDelay({ ...idleDeposit, sinceLastSyncMs: 0 })).toBe(
      DEPOSIT_AUTO_SYNC_INTERVAL_MS,
    );
  });

  it("syncs at once when the deposit page opens with no sync behind it", () => {
    expect(nextAutoSyncDelay(idleDeposit)).toBe(0);
  });

  it("waits a full interval on the form when no sync has happened yet", () => {
    expect(nextAutoSyncDelay(idleForm)).toBe(FORM_AUTO_SYNC_INTERVAL_MS);
  });

  it("counts time already elapsed since the last sync against the interval", () => {
    expect(nextAutoSyncDelay({ ...idleForm, sinceLastSyncMs: 60_000 })).toBe(
      FORM_AUTO_SYNC_INTERVAL_MS - 60_000,
    );
    expect(nextAutoSyncDelay({ ...idleDeposit, sinceLastSyncMs: 30_000 })).toBe(
      DEPOSIT_AUTO_SYNC_INTERVAL_MS - 30_000,
    );
  });

  it("does not double-sync right after a manual sync when the deposit page opens", () => {
    expect(nextAutoSyncDelay({ ...idleDeposit, sinceLastSyncMs: 5_000 })).toBe(
      DEPOSIT_AUTO_SYNC_INTERVAL_MS - 5_000,
    );
  });

  it("syncs at once when the interval has already passed", () => {
    expect(
      nextAutoSyncDelay({
        ...idleForm,
        sinceLastSyncMs: FORM_AUTO_SYNC_INTERVAL_MS + 1,
      }),
    ).toBe(0);
    expect(
      nextAutoSyncDelay({
        ...idleDeposit,
        sinceLastSyncMs: DEPOSIT_AUTO_SYNC_INTERVAL_MS,
      }),
    ).toBe(0);
  });

  it("schedules nothing while a wallet operation is in flight", () => {
    expect(
      nextAutoSyncDelay({ ...idleDeposit, operationInFlight: true }),
    ).toBeNull();
    expect(
      nextAutoSyncDelay({
        ...idleForm,
        operationInFlight: true,
        sinceLastSyncMs: FORM_AUTO_SYNC_INTERVAL_MS * 2,
      }),
    ).toBeNull();
  });

  it("schedules nothing without a wallet, after the engine died, or during a swap", () => {
    expect(
      nextAutoSyncDelay({ ...idleDeposit, walletReady: false }),
    ).toBeNull();
    expect(nextAutoSyncDelay({ ...idleDeposit, engineDied: true })).toBeNull();
    expect(nextAutoSyncDelay({ ...idleDeposit, swapRunning: true })).toBeNull();
    expect(nextAutoSyncDelay({ ...idleForm, swapRunning: true })).toBeNull();
  });
});
