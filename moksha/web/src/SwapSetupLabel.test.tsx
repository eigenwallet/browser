// @vitest-environment jsdom
import type { SwapStartStep, SwapState } from "gui-shared/models";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import SwapSetupLabel, { swapSetupPhase } from "./SwapSetupLabel";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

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

it("cycles slowly and starts again in a new phase", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);

  await act(async () =>
    root.render(<SwapSetupLabel phase="negotiating" amount="1 BTC" />),
  );
  expect(container.textContent).toBe(
    "Asking the maker how much Monero you get for 1 BTC",
  );
  await act(async () => vi.advanceTimersByTime(5_999));
  expect(container.textContent).toContain("Asking the maker");
  await act(async () => vi.advanceTimersByTime(1));
  expect(container.textContent).toBe("Waiting for the maker's offer for 1 BTC");
  await act(async () => vi.advanceTimersByTime(6_000));
  expect(container.textContent).toBe("Setting up the swap with the maker");
  await act(async () => vi.advanceTimersByTime(6_000));
  expect(container.textContent).toContain("Asking the maker");

  await act(async () => vi.advanceTimersByTime(6_000));
  await act(async () => root.render(<SwapSetupLabel phase="accepted" />));
  expect(container.textContent).toBe("Starting the swap");
  await act(async () => root.unmount());
});
