// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({ render: vi.fn(), load: vi.fn() }));
vi.mock("./hcaptchaApi", async (original) => ({
  ...(await original<typeof import("./hcaptchaApi")>()),
  renderHcaptcha: mock.render,
  loadHcaptcha: mock.load,
}));
afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.clearAllMocks();
});
it("retries transient helper failures with bounded delays and removes the failed widget", async () => {
  vi.useFakeTimers();
  const postMessage = vi.fn();
  vi.stubGlobal("parent", { postMessage });
  location.hash = "nonce=nonce&siteKey=public-key";
  document.body.innerHTML = '<div id="captcha"></div>';
  const remove = vi.fn();
  mock.load.mockResolvedValue({});
  mock.render.mockReturnValue(remove);
  await import("./captchaPage");
  await Promise.resolve();
  for (const delay of [1000, 2000, 4000, 8000]) {
    mock.render.mock.calls.at(-1)![7]("network-error");
    expect(postMessage.mock.calls.some(([m]) => m.kind === "error")).toBe(
      false,
    );
    await vi.advanceTimersByTimeAsync(delay);
  }
  expect(mock.render).toHaveBeenCalledTimes(5);
  expect(remove).toHaveBeenCalledTimes(4);
  mock.render.mock.calls.at(-1)![7]("network-error");
  expect(postMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({
      kind: "error",
      value: expect.stringContaining("Please retry"),
    }),
    "*",
  );
  await vi.advanceTimersByTimeAsync(30000);
  expect(mock.render).toHaveBeenCalledTimes(5);
});
