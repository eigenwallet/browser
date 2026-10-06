import { describe, expect, it } from "vitest";
import { createLogStore, type LogArchive, type LogUpdate } from "./logStore";

function fakeArchive() {
  const archive = {
    lines: [] as string[],
    appendFailure: null as Error | null,
    readFailure: null as Error | null,

    async append(lines: string[], retain: number) {
      if (archive.appendFailure != null) {
        throw archive.appendFailure;
      }
      archive.lines = archive.lines.concat(lines).slice(-retain);
    },

    async readAll() {
      if (archive.readFailure != null) {
        throw archive.readFailure;
      }
      return [...archive.lines];
    },
  };

  return archive satisfies LogArchive;
}

function record(store: ReturnType<typeof createLogStore>, ...lines: string[]) {
  store.record({ buffer: `${lines.join("\n")}\n` });
}

function collect(): {
  updates: LogUpdate[];
  listener: (update: LogUpdate) => void;
} {
  const updates: LogUpdate[] = [];
  return { updates, listener: (update) => updates.push(update) };
}

describe("the browser taker's log store", () => {
  it("writes what it buffered, and nothing before it is asked to", async () => {
    const archive = fakeArchive();
    const store = createLogStore(archive, 10);

    record(store, "one", "two");
    expect(archive.lines).toEqual([]);

    await store.flush();

    expect(archive.lines).toEqual(["one", "two"]);
  });

  it("keeps only the newest lines, in both the archive and the buffer", async () => {
    const archive = fakeArchive();
    const store = createLogStore(archive, 3);

    record(store, "one", "two");
    await store.flush();
    record(store, "three", "four");
    await store.flush();

    expect(archive.lines).toEqual(["two", "three", "four"]);

    record(store, "five", "six", "seven", "eight");
    await store.flush();

    expect(archive.lines).toEqual(["six", "seven", "eight"]);
  });

  it("gives an observer everything retained, then each line exactly once", async () => {
    const archive = fakeArchive();
    const store = createLogStore(archive, 10);
    const { updates, listener } = collect();

    record(store, "written");
    await store.flush();
    record(store, "buffered");

    store.observe(listener);
    await store.flush();
    record(store, "later");
    await store.flush();

    expect(updates).toEqual([
      { retained: ["written", "buffered"] },
      { appended: ["later"] },
    ]);
  });

  it("delivers a line recorded between the snapshot's flush and its read once", async () => {
    const archive = fakeArchive();
    const store = createLogStore(archive, 10);
    const { updates, listener } = collect();

    const readAll = archive.readAll;
    archive.readAll = async () => {
      record(store, "raced");
      return readAll();
    };

    store.observe(listener);
    await store.flush();
    await store.flush();

    expect(updates).toEqual([{ retained: [] }, { appended: ["raced"] }]);
  });

  it("never registers an observer that unsubscribed before its read landed", async () => {
    const archive = fakeArchive();
    const store = createLogStore(archive, 10);
    const { updates, listener } = collect();

    const unsubscribe = store.observe(listener);
    unsubscribe();

    record(store, "after");
    await store.flush();

    expect(updates).toEqual([]);
  });

  it("reports a failed write rather than dropping the lines quietly", async () => {
    const archive = fakeArchive();
    const store = createLogStore(archive, 10);
    const { updates, listener } = collect();

    store.observe(listener);
    await store.flush();

    archive.appendFailure = new Error("quota exceeded");
    record(store, "lost");
    await store.flush();

    archive.appendFailure = null;
    record(store, "kept");
    await store.flush();

    expect(updates).toEqual([
      { retained: [] },
      { failure: new Error("quota exceeded") },
      { appended: ["kept"] },
    ]);
    expect(archive.lines).toEqual(["kept"]);
  });

  it("reports a failed read to the observer that asked for it", async () => {
    const archive = fakeArchive();
    const store = createLogStore(archive, 10);
    const { updates, listener } = collect();

    archive.readFailure = new Error("database is gone");
    store.observe(listener);
    await store.flush();

    expect(updates).toEqual([{ failure: new Error("database is gone") }]);
  });
});
