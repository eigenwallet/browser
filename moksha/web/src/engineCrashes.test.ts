import { expect, it, vi } from "vitest";
import {
  createCrashReplica,
  createCrashStore,
  formatEngineCrash,
  type EngineCrash,
} from "./engineCrashes";

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
    clear: () => values.clear(),
  };
}
const report: EngineCrash = {
  id: "crash-one",
  occurredAt: "2026-09-22T01:00:00Z",
  network: "mainnet",
  wasmHash: "actual-wasm",
  expectedWasmHash: "expected-wasm",
  userAgent: "test browser",
  detail:
    "panicked at wallet.rs:42: called Result::unwrap() on an Err value\n" +
    Array.from({ length: 80 }, (_, i) => `at frame_${i}`).join("\n"),
};

it("persists complete reports across reloads separately from rotating logs", () => {
  const disk = memoryStorage();
  const first = createCrashStore(() => disk);
  first.record(report);
  first.record(report);
  first.record({
    ...report,
    id: "crash-two",
    occurredAt: "2026-09-22T02:00:00Z",
  });
  const reloaded = createCrashStore(() => disk).getSnapshot();
  expect(reloaded.historyError).toBeNull();
  expect(reloaded.reports.map((r) => r.id)).toEqual(["crash-two", "crash-one"]);
  expect(reloaded.reports[1]).toEqual(report);
  expect(formatEngineCrash(reloaded.reports[1])).toContain("at frame_79");
  expect(formatEngineCrash(report)).toContain("Loaded Wasm: actual-wasm");
});

it("keeps unsaved crashes available to copy and reports storage failure", () => {
  const disk = memoryStorage();
  disk.setItem = () => {
    throw new Error("quota exceeded");
  };
  const store = createCrashStore(() => disk);
  store.record(report);
  expect(store.getSnapshot().reports).toEqual([report]);
  expect(store.getSnapshot().saveError).toContain(
    "Copy unsaved reports before reloading",
  );
  expect(store.getSnapshot().unsavedReports).toEqual([report]);
});

it.each([
  ["not json", "Could not read crash history"],
  ["null", "Invalid crash report"],
])(
  "reports corrupt stored record %j without removing it or blocking a new crash",
  (stored, historyError) => {
    const disk = memoryStorage();
    disk.setItem("moksha-engine-crash:broken", stored);
    const store = createCrashStore(() => disk);
    store.record(report);
    expect(store.getSnapshot()).toEqual({
      reports: [report],
      historyError: expect.stringContaining(historyError),
      saveError: null,
      unsavedReports: [],
    });
    expect(createCrashStore(() => disk).getSnapshot().reports).toEqual([
      report,
    ]);
    expect(disk.getItem("moksha-engine-crash:" + report.id)).toBe(
      JSON.stringify(report),
    );
    expect(disk.getItem("moksha-engine-crash:broken")).toBe(stored);
  },
);

it("clears only crash history, including corrupt records, and releases its storage", () => {
  const disk = memoryStorage();
  disk.setItem("persist:settings", "keep settings");
  disk.setItem("moksha-engine-crash:broken", "not json");
  const store = createCrashStore(() => disk);
  store.record(report);
  store.clear();
  expect(store.getSnapshot()).toEqual({
    reports: [],
    historyError: null,
    saveError: null,
    unsavedReports: [],
  });
  expect(disk.length).toBe(1);
  expect(disk.getItem("persist:settings")).toBe("keep settings");
  expect(createCrashStore(() => disk).getSnapshot().reports).toEqual([]);
});

const newer = { ...report, id: "newer" };

it.each([
  {
    name: "retries the unsaved crash after freeing space",
    quotaFull: true,
    records: [report],
    expected: {
      reports: [report],
      unsavedReports: [],
      saveError: null,
      stored: [report],
    },
  },
  {
    name: "retains the only copy when storage still refuses writes",
    quotaFull: false,
    records: [report],
    expected: {
      reports: [report],
      unsavedReports: [report],
      saveError: expect.stringContaining("storage unavailable"),
      stored: [],
    },
  },
  {
    name: "keeps each unsaved report when it frees space for only some retries",
    quotaFull: true,
    records: [report, newer],
    expected: {
      reports: [newer, report],
      unsavedReports: [report],
      saveError: expect.stringContaining("quota exceeded"),
      stored: [newer],
    },
  },
])("clearing history $name", ({ quotaFull, records, expected }) => {
  const disk = memoryStorage();
  const setItem = disk.setItem;
  if (quotaFull) {
    setItem(
      "moksha-engine-crash:old",
      JSON.stringify({ ...report, id: "old" }),
    );
    disk.setItem = (key, value) => {
      if (disk.length > 0) throw new Error("quota exceeded");
      setItem(key, value);
    };
  } else {
    disk.setItem = () => {
      throw new Error("storage unavailable");
    };
  }
  const store = createCrashStore(() => disk);
  for (const crash of records) store.record(crash);
  expect(store.getSnapshot().unsavedReports).toHaveLength(records.length);
  store.clear();
  const { reports, unsavedReports, saveError } = store.getSnapshot();
  expect({
    reports,
    unsavedReports,
    saveError,
    stored: createCrashStore(() => disk).getSnapshot().reports,
  }).toEqual(expected);
});

it("shows a wallet tab the background page's crashes and clears them there", () => {
  const replica = createCrashReplica();
  const listener = vi.fn();
  replica.subscribe(listener);
  expect(() => replica.clear()).toThrow("not connected");
  const clear = vi.fn();
  replica.connect(clear);
  const snapshot = {
    reports: [
      {
        id: "crash",
        occurredAt: "2026-10-24T00:00:00Z",
        network: "testnet",
        wasmHash: null,
        expectedWasmHash: null,
        userAgent: "Firefox",
        detail: "panicked",
      },
    ],
    historyError: null,
    saveError: "Could not save a crash.",
    unsavedReports: [],
  };
  replica.received(snapshot);
  replica.received(structuredClone(snapshot));
  expect(listener).toHaveBeenCalledOnce();
  expect(replica.getSnapshot()).toEqual(snapshot);
  replica.clear();
  expect(clear).toHaveBeenCalledOnce();
  expect(() => replica.record()).toThrow("background page");
});
