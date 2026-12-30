import { describe, expect, it } from "vitest";
import {
  SYNC_RECOVERY_FIRST_DELAY_MS as FIRST,
  SYNC_RECOVERY_MAX_DELAY_MS as MAX,
  syncRecoveryDelay,
  type SyncRecoveryInput,
} from "./syncRecovery";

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
