import { describe, expect, it } from "vitest";
import {
  DEPOSIT_AUTO_SYNC_INTERVAL_MS as DEPOSIT,
  FORM_AUTO_SYNC_INTERVAL_MS as FORM,
  nextAutoSyncDelay,
  SYNC_RECOVERY_FIRST_DELAY_MS as FIRST,
  SYNC_RECOVERY_MAX_DELAY_MS as MAX,
  syncRecoveryDelay,
  type AutoSyncInput,
  type SyncRecoveryInput,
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
  it.each<[string, AutoSyncInput, number | null]>([
    ["form right after a sync", { ...idleForm, sinceLastSyncMs: 0 }, FORM],
    [
      "deposit right after a sync",
      { ...idleDeposit, sinceLastSyncMs: 0 },
      DEPOSIT,
    ],
    ["deposit opened with no sync behind it", idleDeposit, 0],
    ["form with no sync yet", idleForm, FORM],
    [
      "form, elapsed time counts",
      { ...idleForm, sinceLastSyncMs: 60_000 },
      FORM - 60_000,
    ],
    [
      "deposit, elapsed time counts",
      { ...idleDeposit, sinceLastSyncMs: 30_000 },
      DEPOSIT - 30_000,
    ],
    [
      "deposit after a manual sync",
      { ...idleDeposit, sinceLastSyncMs: 5_000 },
      DEPOSIT - 5_000,
    ],
    ["form past its interval", { ...idleForm, sinceLastSyncMs: FORM + 1 }, 0],
    [
      "deposit at its interval",
      { ...idleDeposit, sinceLastSyncMs: DEPOSIT },
      0,
    ],
    [
      "deposit during a wallet operation",
      { ...idleDeposit, operationInFlight: true },
      null,
    ],
    [
      "overdue form during a wallet operation",
      { ...idleForm, operationInFlight: true, sinceLastSyncMs: FORM * 2 },
      null,
    ],
    ["deposit without a wallet", { ...idleDeposit, walletReady: false }, null],
    [
      "deposit after the engine died",
      { ...idleDeposit, engineDied: true },
      null,
    ],
    ["deposit during a swap", { ...idleDeposit, swapRunning: true }, null],
    ["form during a swap", { ...idleForm, swapRunning: true }, null],
  ])("%s", (_, input, delay) => {
    expect(nextAutoSyncDelay(input)).toBe(delay);
  });
});

const failedIdle: SyncRecoveryInput = {
  failed: true,
  walletReady: true,
  engineDied: false,
  operationInFlight: false,
  swapRunning: false,
  attempts: 0,
};

describe("syncRecoveryDelay", () => {
  it.each<[string, SyncRecoveryInput, number | null]>([
    ["first attempt after a failure", failedIdle, FIRST],
    [
      "second attempt waits twice as long",
      { ...failedIdle, attempts: 1 },
      2 * FIRST,
    ],
    ["the wait stops at the maximum", { ...failedIdle, attempts: 20 }, MAX],
    ["no failure, no recovery", { ...failedIdle, failed: false }, null],
    ["no wallet", { ...failedIdle, walletReady: false }, null],
    ["dead engine", { ...failedIdle, engineDied: true }, null],
    ["a sync is running", { ...failedIdle, operationInFlight: true }, null],
    ["a swap is running", { ...failedIdle, swapRunning: true }, null],
  ])("%s", (_name, input, expected) => {
    expect(syncRecoveryDelay(input)).toBe(expected);
  });
});
