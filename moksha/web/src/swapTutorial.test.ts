import { describe, expect, it } from "vitest";
import {
  SWAP_TUTORIAL_POSTPONE_MS,
  SWAP_TUTORIAL_STEPS,
  WEBSITE_SWAP_TUTORIAL_STEPS,
  SWAP_TUTORIAL_TARGETS,
  swapTutorialAnchor,
  swapTutorialAnchorSelector,
  swapTutorialIsDue,
} from "./swapTutorial";

describe("swapTutorialIsDue", () => {
  it("is due until the visitor answers it", () => {
    expect(swapTutorialIsDue({ status: "pending" }, 0)).toBe(true);
  });

  it("stays away while a postponement runs, and comes back after it", () => {
    const showAfterMs = 10_000 + SWAP_TUTORIAL_POSTPONE_MS;
    const postponed = { status: "postponed", showAfterMs } as const;

    expect(swapTutorialIsDue(postponed, 10_000)).toBe(false);
    expect(swapTutorialIsDue(postponed, showAfterMs - 1)).toBe(false);
    expect(swapTutorialIsDue(postponed, showAfterMs)).toBe(true);
  });

  it("never comes back once finished", () => {
    expect(swapTutorialIsDue({ status: "finished" }, Number.MAX_VALUE)).toBe(
      false,
    );
  });
});

describe("WEBSITE_SWAP_TUTORIAL_STEPS", () => {
  it("skips the address, which the extension asks for", () => {
    expect(WEBSITE_SWAP_TUTORIAL_STEPS.map((step) => step.target)).toEqual([
      "wallet",
      "amount",
      "start",
    ]);
    expect(WEBSITE_SWAP_TUTORIAL_STEPS.at(-1)?.title).toBe(
      "Continue in extension",
    );
  });
});

describe("SWAP_TUTORIAL_STEPS", () => {
  it("walks every target once, in the declared order", () => {
    expect(SWAP_TUTORIAL_STEPS.map((step) => step.target)).toEqual([
      ...SWAP_TUTORIAL_TARGETS,
    ]);
  });

  it("marks and finds a control by the same attribute", () => {
    const anchor = swapTutorialAnchor("amount");
    const [attribute, value] = Object.entries(anchor)[0];

    expect(swapTutorialAnchorSelector("amount")).toBe(
      `[${attribute}="${value}"]`,
    );
  });
});
