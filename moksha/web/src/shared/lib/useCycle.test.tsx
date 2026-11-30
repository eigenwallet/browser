// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useCycle } from "./useCycle";

it("moves to the next index every period and starts again after the last", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  function Cycle() {
    return <output>{useCycle(3, 6_000)}</output>;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Cycle />));
    const seen = [container.textContent];
    for (let step = 0; step < 4; step++) {
      await act(async () => vi.advanceTimersByTime(6_000));
      seen.push(container.textContent);
    }
    expect(seen).toEqual(["0", "1", "2", "0", "1"]);
    await act(async () => vi.advanceTimersByTime(5_999));
    expect(container.textContent).toBe("1");
    await act(async () => root.unmount());
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
