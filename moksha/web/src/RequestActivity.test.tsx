// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import RequestActivity from "./RequestActivity";
import { websiteRequestReceived } from "./extensionActivity";

it("stays quiet until a routed request and extends activity through ten seconds after the newest request", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const element = document.createElement("div");
  const root = createRoot(element);
  try {
    await act(async () => root.render(<RequestActivity />));
    const wire = element.querySelector('[data-testid="request-activity"]')!;
    expect(wire.getAttribute("aria-label")).toBe(
      "Connection between the site and extension",
    );
    await act(async () => websiteRequestReceived());
    expect(wire.querySelectorAll("[aria-hidden=true]")).toHaveLength(12);
    expect(wire.getAttribute("aria-label")).toContain("Requests moving");
    await act(async () => vi.advanceTimersByTime(8_000));
    await act(async () => websiteRequestReceived());
    await act(async () => vi.advanceTimersByTime(9_900));
    expect(wire.getAttribute("aria-label")).toContain("Requests moving");
    await act(async () => vi.advanceTimersByTime(100));
    expect(wire.querySelectorAll("[aria-hidden=true]")).toHaveLength(0);
    expect(wire.getAttribute("aria-label")).toBe(
      "Connection between the site and extension",
    );
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
