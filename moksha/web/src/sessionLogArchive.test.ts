import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sessionLogArchive } from "./logArchive";

let stored: Map<string, unknown>;
let writtenKeys: string[][];

beforeEach(() => {
  stored = new Map();
  writtenKeys = [];
  vi.stubGlobal("browser", {
    storage: {
      session: {
        async get(keys: string | string[]) {
          const result: Record<string, unknown> = {};
          for (const key of typeof keys === "string" ? [keys] : keys)
            if (stored.has(key)) result[key] = structuredClone(stored.get(key));
          return result;
        },
        async set(values: Record<string, unknown>) {
          writtenKeys.push(Object.keys(values));
          for (const [key, value] of Object.entries(values))
            stored.set(key, structuredClone(value));
        },
        async remove(keys: string | string[]) {
          for (const key of typeof keys === "string" ? [keys] : keys)
            stored.delete(key);
        },
      },
    },
  });
});

afterEach(() => vi.unstubAllGlobals());

const lines = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => `line ${from + i}`);

it("keeps lines in order across chunk boundaries", async () => {
  const archive = sessionLogArchive();
  await archive.append(lines(0, 700), 10_000);
  await archive.append(lines(700, 600), 10_000);
  expect(await archive.readAll()).toEqual(lines(0, 1300));
});

it("keeps only the newest lines and removes old chunks", async () => {
  const archive = sessionLogArchive();
  for (let start = 0; start < 3000; start += 250)
    await archive.append(lines(start, 250), 1200);
  expect(await archive.readAll()).toEqual(lines(1800, 1200));
  const chunks = [...stored.keys()].filter((key) => key !== "moksha:log:index");
  expect(chunks.length).toBeLessThanOrEqual(4);
});

it("rewrites only the newest chunk for a small flush", async () => {
  const archive = sessionLogArchive();
  await archive.append(lines(0, 1200), 10_000);
  writtenKeys = [];
  await archive.append(lines(1200, 10), 10_000);
  expect(writtenKeys).toEqual([["moksha:log:2", "moksha:log:index"]]);
});

it("starts empty", async () => {
  expect(await sessionLogArchive().readAll()).toEqual([]);
});
