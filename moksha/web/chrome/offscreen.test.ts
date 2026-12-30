import { afterEach, expect, it, vi } from "vitest";
import { OFFSCREEN_CHECK, OFFSCREEN_FAILED, OFFSCREEN_IDLE, OFFSCREEN_PING } from "./protocol";

vi.mock("./platformBridge", () => ({
  installPlatformBridge: async () => {
    throw new Error("Bridge failed");
  },
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
  Reflect.deleteProperty(globalThis, "__mokshaOffscreenDocument");
});

it("reports a failed start and keeps reloading with longer waits", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
  const stored = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  });
  const reload = vi.fn();
  vi.stubGlobal("location", { reload });
  const report = vi.fn();
  const onMessage = { addListener: vi.fn() };
  vi.stubGlobal("chrome", {
    runtime: {
      onMessage,
      sendMessage: async ({ type }: { type: string }) => {
        if (type === OFFSCREEN_CHECK) return { offscreen: true };
        if (type === OFFSCREEN_FAILED) return report();
        throw new Error(type);
      },
    },
  });
  for (const [index, wait] of [3_000, 30_000, 120_000, 600_000, 600_000].entries()) {
    vi.resetModules();
    await import("./offscreen");
    await vi.advanceTimersByTimeAsync(wait - 1);
    expect(reload).toHaveBeenCalledTimes(index);
    await vi.advanceTimersByTimeAsync(1);
    expect(reload).toHaveBeenCalledTimes(index + 1);
    expect(report).toHaveBeenCalledTimes(index + 1);
  }
  const respond = vi.fn();
  onMessage.addListener.mock.lastCall![0]({ type: OFFSCREEN_PING }, {}, respond);
  expect(respond).toHaveBeenLastCalledWith({ ready: false });
  onMessage.addListener.mock.lastCall![0]({ type: OFFSCREEN_IDLE }, {}, respond);
  await vi.advanceTimersByTimeAsync(0);
  expect(respond).toHaveBeenLastCalledWith(true);
});
