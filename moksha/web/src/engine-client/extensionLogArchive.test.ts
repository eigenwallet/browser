import { afterEach, expect, it, vi } from "vitest";

vi.mock("./extensionTransport", () => ({ usesExtension: false }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("keeps the background page's engine log in session storage only", async () => {
  vi.useFakeTimers();
  const written: Record<string, unknown> = {};
  const session = {
    get: vi.fn(async (key: string) =>
      key in written ? { [key]: written[key] } : {},
    ),
    set: vi.fn(async (values: Record<string, unknown>) => {
      Object.assign(written, values);
    }),
    remove: vi.fn(async () => undefined),
  };
  const open = vi.fn();
  vi.stubGlobal("indexedDB", { open });
  vi.stubGlobal("browser", {
    extension: { inIncognitoContext: false },
    storage: { session },
  });
  const { browserLogs } = await import("@/engine-client/logStore");
  browserLogs.record({ buffer: "an engine line" });
  await vi.advanceTimersByTimeAsync(2_000);
  expect(session.set).toHaveBeenCalled();
  expect(JSON.stringify(written)).toContain("an engine line");
  expect(open).not.toHaveBeenCalled();
});
