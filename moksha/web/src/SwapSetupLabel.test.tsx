import type { SwapStartStep, SwapState } from "gui-shared/models";
import { expect, it } from "vitest";
import { swapSetupPhase } from "./SwapSetupLabel";

it("follows the engine's real steps", () => {
  const approve = (answer: boolean | undefined) =>
    ({ type: "Approve", content: { answer } }) as SwapStartStep;
  const inflight = {
    curr: { type: "SwapSetupInflight", content: { btc_lock_amount: 1_000 } },
  } as SwapState;

  expect(swapSetupPhase(undefined, null)).toBe("preparing");
  expect(
    swapSetupPhase({ type: "Starting", content: { swap_id: "swap" } }, null),
  ).toBe("preparing");
  expect(
    swapSetupPhase(
      { type: "Starting", content: { swap_id: "swap" } },
      inflight,
    ),
  ).toBe("negotiating");
  expect(swapSetupPhase(approve(undefined), inflight)).toBe("negotiating");
  expect(swapSetupPhase(approve(true), inflight)).toBe("accepted");
  expect(
    swapSetupPhase({ type: "Run", content: { swap_id: "swap" } }, inflight),
  ).toBe("accepted");
});
