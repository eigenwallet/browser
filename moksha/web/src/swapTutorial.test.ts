import { describe, expect, it } from "vitest";
import { SWAP_TUTORIAL_POSTPONE_MS, swapTutorialIsDue } from "./swapTutorial";

describe("swapTutorialIsDue", () => {
  it("is due until answered, waits out a postponement and never returns once finished", () => {
    expect(swapTutorialIsDue({ status: "pending" }, 0)).toBe(true);

    const showAfterMs = 10_000 + SWAP_TUTORIAL_POSTPONE_MS;
    const postponed = { status: "postponed", showAfterMs } as const;
    expect(swapTutorialIsDue(postponed, 10_000)).toBe(false);
    expect(swapTutorialIsDue(postponed, showAfterMs - 1)).toBe(false);
    expect(swapTutorialIsDue(postponed, showAfterMs)).toBe(true);

    expect(swapTutorialIsDue({ status: "finished" }, Number.MAX_VALUE)).toBe(
      false,
    );
  });
});
