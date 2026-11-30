// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { secondsUntilDeadline, useCountdown, useNow } from "./useNow";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(10_400);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function mount(element: React.ReactNode) {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(element));
  return {
    text: () => container.textContent,
    unmount: () => act(async () => root.unmount()),
  };
}

it("counts whole seconds and never goes below zero", () => {
  expect(secondsUntilDeadline(43_001, 1_000)).toBe(43);
  expect(secondsUntilDeadline(43_001, 43_001)).toBe(0);
  expect(secondsUntilDeadline(43_001, 50_000)).toBe(0);
});

it("gives the time of the mount and renews it every period", async () => {
  const renders = vi.fn();
  function Clock() {
    const now = useNow(1_000);
    renders(now);
    return <output>{now}</output>;
  }
  const page = await mount(<Clock />);
  try {
    expect(page.text()).toBe("10400");
    await act(async () => vi.advanceTimersByTime(999));
    expect(page.text()).toBe("10400");
    await act(async () => vi.advanceTimersByTime(1));
    expect(page.text()).toBe("11400");
    await act(async () => vi.advanceTimersByTime(1_000));
    expect(page.text()).toBe("12400");
    expect(renders.mock.calls.map(([now]) => now)).toEqual([
      10_400, 11_400, 12_400,
    ]);
  } finally {
    await page.unmount();
  }
  expect(vi.getTimerCount()).toBe(0);
});

it("never shows an event of just before the mount as in the future", async () => {
  function Age({ atMs }: { atMs: number }) {
    const seconds = Math.floor((useNow(1_000) - atMs) / 1_000);
    return <output>{seconds < 0 ? `in ${-seconds} s` : `${seconds} s ago`}</output>;
  }
  vi.setSystemTime(10_950);
  const first = await mount(<Age atMs={10_900} />);
  expect(first.text()).toBe("0 s ago");
  await act(async () => vi.advanceTimersByTime(500));
  const second = await mount(<Age atMs={11_400} />);
  try {
    expect(first.text()).toBe("0 s ago");
    expect(second.text()).toBe("0 s ago");
  } finally {
    await first.unmount();
    await second.unmount();
  }
  expect(vi.getTimerCount()).toBe(0);
});

it("counts down to the deadline and renders only when the seconds change", async () => {
  const renders = vi.fn();
  function Countdown({ deadlineMs }: { deadlineMs: number }) {
    const secondsLeft = useCountdown(deadlineMs);
    renders(secondsLeft);
    return <output>{secondsLeft}</output>;
  }
  const page = await mount(<Countdown deadlineMs={12_400} />);
  try {
    expect(page.text()).toBe("2");
    await act(async () => vi.advanceTimersByTime(750));
    expect(page.text()).toBe("2");
    await act(async () => vi.advanceTimersByTime(250));
    expect(page.text()).toBe("1");
    await act(async () => vi.advanceTimersByTime(5_000));
    expect(page.text()).toBe("0");
    expect(renders.mock.calls.map(([seconds]) => seconds)).toEqual([2, 1, 0]);
  } finally {
    await page.unmount();
  }
  expect(vi.getTimerCount()).toBe(0);
});

it("renders the countdown on the server", () => {
  function Countdown() {
    return <output>{useCountdown(13_400)}</output>;
  }
  expect(renderToStaticMarkup(<Countdown />)).toBe("<output>3</output>");
});
