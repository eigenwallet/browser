// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import RequestActivity from "./RequestActivity";
import { websiteRequestReceived } from "./extensionActivity";

it("animates only real requests for ten seconds after the latest request", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const container = document.createElement("div");
  const root = createRoot(container);
  const packets = () => container.querySelectorAll('[aria-hidden="true"]');
  try {
    await act(async () => root.render(<RequestActivity />));
    expect(packets()).toHaveLength(0);
    await act(async () => websiteRequestReceived());
    expect(packets()).toHaveLength(12);
    await act(async () => vi.advanceTimersByTime(9_000));
    expect(packets()).toHaveLength(12);
    await act(async () => websiteRequestReceived());
    await act(async () => vi.advanceTimersByTime(9_999));
    expect(packets()).toHaveLength(12);
    await act(async () => vi.advanceTimersByTime(1));
    expect(packets()).toHaveLength(0);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
