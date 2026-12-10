import type { SwapStartStep } from "gui-shared/models";
import { expect, it } from "vitest";
import { swapSetupPhase } from "./SwapSetupLabel";

it("follows the engine's real steps", () => {
  const approve = (answer: boolean | undefined) =>
    ({ type: "Approve", content: { answer } }) as SwapStartStep;

  expect(swapSetupPhase(undefined)).toBe("preparing");
  expect(
    swapSetupPhase({ type: "Starting", content: { swap_id: "swap" } }),
  ).toBe("preparing");
  expect(swapSetupPhase(approve(undefined))).toBe("preparing");
  expect(swapSetupPhase(approve(true))).toBe("accepted");
  expect(swapSetupPhase({ type: "Run", content: { swap_id: "swap" } })).toBe(
    "accepted",
  );
});
