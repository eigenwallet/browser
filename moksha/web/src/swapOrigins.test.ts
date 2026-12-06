import { expect, it, vi } from "vitest";
import { loadSwapOrigins } from "@/swapOrigins";

const KEY = "moksha-swap-origins";

function storage(initial: Record<string, unknown> = {}) {
  const values = { ...initial };
  return {
    values,
    get: vi.fn(async (key: string) =>
      key in values ? { [key]: values[key] } : {},
    ),
    set: vi.fn(async (next: Record<string, unknown>) => {
      Object.assign(values, structuredClone(next));
    }),
  };
}

it("knows a swap only on the website that started it", async () => {
  const origins = await loadSwapOrigins(storage());
  expect(origins.startedOn("swap", "https://a.test", false)).toBe(false);
  await origins.record("swap", "https://a.test", false);
  expect(origins.startedOn("swap", "https://a.test", false)).toBe(true);
  expect(origins.startedOn("swap", "https://b.test", false)).toBe(false);
  expect(origins.startedOn("other", "https://a.test", false)).toBe(false);
});

it("finds a swap's website again after a restart", async () => {
  const local = storage();
  const first = await loadSwapOrigins(local);
  await first.record("one", "https://a.test", false);
  await first.record("two", "https://b.test", false);

  const restarted = await loadSwapOrigins(local);
  expect(restarted.startedOn("one", "https://a.test", false)).toBe(true);
  expect(restarted.startedOn("two", "https://b.test", false)).toBe(true);
});

it("never writes a private window's website or shows it in a normal window", async () => {
  const local = storage();
  const origins = await loadSwapOrigins(local);
  await origins.record("private", "https://a.test", true);
  expect(origins.startedOn("private", "https://a.test", true)).toBe(true);
  expect(origins.startedOn("private", "https://a.test", false)).toBe(false);
  expect(local.set).not.toHaveBeenCalled();

  await origins.record("normal", "https://b.test", false);
  expect(local.values[KEY]).toEqual({ normal: "https://b.test" });
  const restarted = await loadSwapOrigins(local);
  expect(restarted.startedOn("private", "https://a.test", true)).toBe(false);
});

it.each(["https://a.test", 7, { swap: 7 }, { swap: null }])(
  "refuses to start from the unreadable stored value %j",
  async (stored) => {
    await expect(loadSwapOrigins(storage({ [KEY]: stored }))).rejects.toThrow(
      "not readable",
    );
  },
);

it("reports a failed write, and still makes the next one", async () => {
  const local = storage();
  const origins = await loadSwapOrigins(local);
  local.set.mockRejectedValueOnce(new Error("disk full"));

  await expect(origins.record("one", "https://a.test", false)).rejects.toThrow(
    "disk full",
  );
  expect(origins.startedOn("one", "https://a.test", false)).toBe(true);

  await origins.record("two", "https://b.test", false);
  expect(local.values[KEY]).toEqual({
    one: "https://a.test",
    two: "https://b.test",
  });
});

it("writes one at a time, so a slow write cannot replace a newer one", async () => {
  const local = storage();
  const origins = await loadSwapOrigins(local);
  let finishFirst!: () => void;
  local.set.mockImplementationOnce(
    (next) =>
      new Promise<void>((resolve) => {
        finishFirst = () => {
          Object.assign(local.values, structuredClone(next));
          resolve();
        };
      }),
  );
  const first = origins.record("one", "https://a.test", false);
  const second = origins.record("two", "https://b.test", false);
  await Promise.resolve();
  expect(local.set).toHaveBeenCalledOnce();
  finishFirst();
  await Promise.all([first, second]);
  expect(local.values[KEY]).toEqual({
    one: "https://a.test",
    two: "https://b.test",
  });
});
