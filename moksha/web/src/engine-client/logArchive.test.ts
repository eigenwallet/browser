import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createLocalLogArchive,
  LOG_INDEX_KEY,
  logChunkKey,
  RETAINED_LINES,
  observeLocalLogs,
  type LogStorageArea,
  type LogStorageChange,
  type LogStorageEvents,
  type LogUpdate,
} from "./logArchive";

function createFakeLocalStorage() {
  const stored = new Map<string, unknown>();
  const writtenKeys: string[][] = [];
  const listeners = new Set<
    (changes: Record<string, LogStorageChange>, area: string) => void
  >();
  let failReads = false;

  const area: LogStorageArea = {
    async get(keys: string | string[]) {
      if (failReads) throw new Error("storage read failed");
      const result: Record<string, unknown> = {};
      for (const key of typeof keys === "string" ? [keys] : keys) {
        if (stored.has(key)) result[key] = structuredClone(stored.get(key));
      }
      return result;
    },
    async set(values: Record<string, unknown>) {
      writtenKeys.push(Object.keys(values));
      const changes: Record<string, LogStorageChange> = {};
      for (const [key, value] of Object.entries(values)) {
        const oldValue = stored.has(key)
          ? structuredClone(stored.get(key))
          : undefined;
        const newValue = structuredClone(value);
        stored.set(key, newValue);
        changes[key] = { oldValue, newValue };
      }
      for (const listener of listeners) {
        listener(changes, "local");
      }
    },
    async remove(keys: string | string[]) {
      for (const key of typeof keys === "string" ? [keys] : keys) {
        stored.delete(key);
      }
    },
  };

  const onChanged: LogStorageEvents = {
    addListener(listener) {
      listeners.add(listener);
    },
    removeListener(listener) {
      listeners.delete(listener);
    },
  };

  return {
    stored,
    writtenKeys,
    area,
    onChanged,
    setFailReads(fail: boolean) {
      failReads = fail;
    },
  };
}

const lines = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => `line ${from + i}`);

describe("logArchive", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reports an incomplete snapshot and recovers after the next flush", async () => {
    const { area, onChanged } = createFakeLocalStorage();
    const writer = createLocalLogArchive(area);
    await writer.append(["first"]);
    let missing = true;
    const updates: LogUpdate[] = [];
    const stop = observeLocalLogs(
      (update) => updates.push(update),
      {
        ...area,
        async get(keys) {
          const result = await area.get(keys);
          if (missing) delete result[logChunkKey(0)];
          return result;
        },
      },
      onChanged,
    );
    try {
      await vi.waitFor(() => expect(updates[0]).toHaveProperty("failure"));
      missing = false;
      await writer.append(["second"]);
      await vi.waitFor(() =>
        expect(updates[1]).toEqual({ retained: ["first", "second"] }),
      );
    } finally {
      stop();
    }
  });

  it.each([
    ["initial read", 1, 0],
    ["incremental read", 1, 1],
    ["chunk boundary", 499, 1],
    ["full wrap", 3, 10_001],
  ] as const)("aligns the cursor on a racing %s", async (_, count, batch) => {
    const { area, onChanged } = createFakeLocalStorage();
    const writer = createLocalLogArchive(area);
    await writer.append(lines(0, count));
    let race = batch === 0;
    const reader = {
      ...area,
      async get(keys: string | string[]) {
        if (race && Array.isArray(keys)) {
          race = false;
          await createLocalLogArchive(area).append(lines(count + batch, 1));
        }
        return area.get(keys);
      },
    };
    let seen: string[] = [];
    const failures: Error[] = [];
    const stop = observeLocalLogs(
      (update) => {
        if ("failure" in update) {
          failures.push(update.failure);
          return;
        }
        seen =
          "retained" in update
            ? update.retained
            : seen.concat(update.appended).slice(-RETAINED_LINES);
      },
      reader,
      onChanged,
    );
    try {
      if (batch) {
        await vi.waitFor(() => expect(seen).toHaveLength(count));
        race = true;
        await writer.append(lines(count, batch));
      }
      await vi.waitFor(() => expect(race).toBe(false));
      await writer.append(["sentinel"]);
      await vi.waitFor(() => expect(seen.at(-1)).toBe("sentinel"));
      expect(failures).toEqual([]);
      expect(seen).toEqual(await writer.readAll());
    } finally {
      stop();
    }
  });

  it("keeps lines in order across chunk boundaries", async () => {
    const { area } = createFakeLocalStorage();
    const archive = createLocalLogArchive(area);
    await archive.append(lines(0, 700), 10_000);
    await archive.append(lines(700, 600), 10_000);
    expect(await archive.readAll()).toEqual(lines(0, 1300));
  });

  it("keeps only the newest lines and removes old chunks", async () => {
    const { area, stored } = createFakeLocalStorage();
    const archive = createLocalLogArchive(area);
    for (let start = 0; start < 3000; start += 250) {
      await archive.append(lines(start, 250), 1200);
    }
    expect(await archive.readAll()).toEqual(lines(1800, 1200));
    const chunks = [...stored.keys()].filter((key) => key !== LOG_INDEX_KEY);
    expect(chunks.length).toBeLessThanOrEqual(4);
  });

  it("rewrites only the newest chunk for a small flush", async () => {
    const { area, writtenKeys } = createFakeLocalStorage();
    const archive = createLocalLogArchive(area);
    await archive.append(lines(0, 1200), 10_000);
    writtenKeys.length = 0;
    await archive.append(lines(1200, 10), 10_000);
    expect(writtenKeys).toEqual([["moksha:logs:2", LOG_INDEX_KEY]]);
  });

  it("rejects malformed index instead of silently resetting", async () => {
    const { area, stored } = createFakeLocalStorage();
    stored.set(LOG_INDEX_KEY, { broken: true });
    const archive = createLocalLogArchive(area);
    await expect(archive.readAll()).rejects.toThrow("Malformed log index");
  });

  it("observes retained lines, incremental appends, and front-trim wraps without offset drift", async () => {
    const { area, onChanged } = createFakeLocalStorage();
    const archive = createLocalLogArchive(area);
    await archive.append(lines(0, 3), 5);

    const updates: LogUpdate[] = [];
    const stop = observeLocalLogs(
      (update) => updates.push(update),
      area,
      onChanged,
    );

    await vi.waitFor(() =>
      expect(updates).toEqual([{ retained: lines(0, 3) }]),
    );

    await archive.append(lines(3, 4), 5);
    await vi.waitFor(() =>
      expect(updates).toEqual([
        { retained: lines(0, 3) },
        { appended: lines(3, 4) },
      ]),
    );

    await archive.append(lines(7, 6), 5);
    await vi.waitFor(() =>
      expect(updates).toEqual([
        { retained: lines(0, 3) },
        { appended: lines(3, 4) },
        { retained: lines(8, 5) },
      ]),
    );

    stop();
  });

  it("recovers on the next storage change after an initial read failure", async () => {
    const { area, onChanged, setFailReads } = createFakeLocalStorage();
    const archive = createLocalLogArchive(area);
    await archive.append(["before"], 10_000);

    setFailReads(true);
    const updates: LogUpdate[] = [];
    const stop = observeLocalLogs(
      (update) => updates.push(update),
      area,
      onChanged,
    );

    await vi.waitFor(() => expect(updates).toHaveLength(1));
    expect("failure" in updates[0]).toBe(true);

    setFailReads(false);
    await archive.append(["after"], 10_000);
    await vi.waitFor(() => expect(updates).toHaveLength(2));
    expect(updates[1]).toEqual({ retained: ["before", "after"] });

    stop();
  });
});
