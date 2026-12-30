import { extensionApi } from "@/shared/lib/extensionApi";

export const RETAINED_LINES = 10_000;
export const CHUNK_LINES = 500;
export const LOG_INDEX_KEY = "moksha:logs:index";
export const logChunkKey = (n: number): string => `moksha:logs:${n}`;

export interface LogStorageArea {
  get(key: string | string[]): Promise<Record<string, unknown>>;
  set(values: Record<string, unknown>): Promise<void>;
  remove(key: string | string[]): Promise<void>;
}

export interface LogStorageChange {
  oldValue?: unknown;
  newValue?: unknown;
}

export interface LogStorageEvents {
  addListener(
    listener: (
      changes: Record<string, LogStorageChange>,
      area: string,
    ) => void,
  ): void;
  removeListener(
    listener: (
      changes: Record<string, LogStorageChange>,
      area: string,
    ) => void,
  ): void;
}

export type LogUpdate =
  | { retained: string[] }
  | { appended: string[] }
  | { failure: Error };

interface LogIndex {
  first: number;
  last: number;
  total: number;
  next: number;
}

export interface LogArchive {
  append(lines: string[], retain?: number): Promise<void>;
  readAll(): Promise<string[]>;
}

export interface LogStorageStats {
  lines: number;
  maxLines: number;
  chunks: number;
  bytes: number;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function parseIndex(value: unknown): LogIndex {
  if (value === undefined) {
    return { first: 0, last: 0, total: 0, next: 0 };
  }
  if (value === null || typeof value !== "object") {
    throw new Error("Malformed log index in storage");
  }
  const { first, last, total, next } = value as Partial<LogIndex>;
  if (
    typeof first !== "number" ||
    typeof last !== "number" ||
    typeof total !== "number" ||
    typeof next !== "number" ||
    !Number.isInteger(first) ||
    !Number.isInteger(last) ||
    !Number.isInteger(total) ||
    !Number.isInteger(next) ||
    first < 0 ||
    last < first ||
    total < 0 ||
    next < total
  ) {
    throw new Error("Malformed log index in storage");
  }
  return { first, last, total, next };
}

function parseChunk(value: unknown, key: string): string[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    !value.every((item): item is string => typeof item === "string")
  ) {
    throw new Error(`Malformed log chunk ${key} in storage`);
  }
  return value;
}

function chunkKeys(first: number, last: number): string[] {
  return Array.from({ length: last - first + 1 }, (_, offset) =>
    logChunkKey(first + offset),
  );
}

async function readChunkRange(
  storage: LogStorageArea,
  first: number,
  last: number,
): Promise<string[]> {
  const keys = chunkKeys(first, last);
  const stored = await storage.get(keys);
  return keys.flatMap((key) => parseChunk(stored[key], key));
}

export function createLocalLogArchive(
  storage: LogStorageArea = extensionApi().storage.local,
): LogArchive {
  let queue: Promise<unknown> = Promise.resolve();

  function serialized<T>(operation: () => Promise<T>): Promise<T> {
    const result = queue.then(operation);
    queue = result.catch(() => undefined);
    return result;
  }

  async function readIndex(): Promise<LogIndex> {
    const stored = await storage.get(LOG_INDEX_KEY);
    return parseIndex(stored[LOG_INDEX_KEY]);
  }

  async function readChunk(n: number): Promise<string[]> {
    const key = logChunkKey(n);
    const stored = await storage.get(key);
    return parseChunk(stored[key], key);
  }

  return {
    append(lines: string[], retain: number = RETAINED_LINES) {
      if (lines.length === 0) return Promise.resolve();
      const incoming = lines.length > retain ? lines.slice(-retain) : lines;

      return serialized(async () => {
        const at = await readIndex();
        let current = await readChunk(at.last);
        const writes: Record<string, unknown> = {};

        for (const line of incoming) {
          if (current.length >= CHUNK_LINES) {
            writes[logChunkKey(at.last)] = current;
            at.last += 1;
            current = [];
          }
          current.push(line);
        }
        writes[logChunkKey(at.last)] = current;
        at.total += incoming.length;
        at.next += lines.length;

        const dropped: string[] = [];
        while (at.first < at.last) {
          const oldestKey = logChunkKey(at.first);
          const oldest =
            oldestKey in writes
              ? (writes[oldestKey] as string[])
              : await readChunk(at.first);
          if (at.total - oldest.length < retain) break;
          at.total -= oldest.length;
          delete writes[oldestKey];
          dropped.push(oldestKey);
          at.first += 1;
        }

        const oldestKey = logChunkKey(at.first);
        const oldest =
          oldestKey in writes
            ? (writes[oldestKey] as string[])
            : await readChunk(at.first);
        const excess = at.total - retain;
        if (excess > 0) {
          writes[oldestKey] = oldest.slice(excess);
          at.total -= excess;
        }

        await storage.set({ ...writes, [LOG_INDEX_KEY]: at });
        if (dropped.length > 0) {
          await storage.remove(dropped);
        }
      });
    },

    readAll() {
      return serialized(async () => {
        const at = await readIndex();
        if (at.total === 0) return [];
        return readChunkRange(storage, at.first, at.last);
      });
    },
  };
}

let sharedArchive: LogArchive | null = null;

export function localLogArchive(): LogArchive {
  sharedArchive ??= createLocalLogArchive();
  return sharedArchive;
}

export function appendLogs(lines: string[]): Promise<void> {
  return localLogArchive().append(lines);
}

export function observeLocalLogs(
  listener: (update: LogUpdate) => void,
  storage: LogStorageArea | undefined = extensionApi()?.storage?.local,
  onChanged: LogStorageEvents | undefined = extensionApi()?.storage
    ?.onChanged as LogStorageEvents | undefined,
): () => void {
  if (!storage || !onChanged) {
    listener({
      failure: new Error("Extension local storage observation is unavailable"),
    });
    return () => {};
  }

  let active = true;
  let cursorNext: number | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  function enqueue(operation: () => Promise<void>): void {
    const next = queue.then(operation);
    queue = next.catch(() => undefined);
  }

  async function sync(): Promise<void> {
    if (!active) return;
    try {
      const index = await storage!.get(LOG_INDEX_KEY);
      const plan = parseIndex(index[LOG_INDEX_KEY]);
      if (!active) return;
      if (plan.total === 0) {
        cursorNext = plan.next;
        listener({ retained: [] });
        return;
      }

      const delta = cursorNext === null ? null : plan.next - cursorNext;
      if (delta === 0) return;
      const first =
        delta === null || delta < 0 || delta > plan.total
          ? plan.first
          : Math.max(plan.first, plan.last - Math.ceil(delta / CHUNK_LINES));

      const keys = chunkKeys(first, plan.last);
      const stored = await storage!.get([LOG_INDEX_KEY, ...keys]);
      if (!active) return;
      const at = parseIndex(stored[LOG_INDEX_KEY]);
      if (at.last !== plan.last || at.first !== plan.first) return;

      const lines = keys.flatMap((key) => parseChunk(stored[key], key));
      const count = cursorNext === null ? null : at.next - cursorNext;
      if (first === at.first && lines.length !== at.total) {
        throw new Error("Incomplete log archive in storage");
      }
      if (count !== null && count > 0 && count <= lines.length) {
        cursorNext = at.next;
        listener({ appended: lines.slice(-count) });
      } else if (first === at.first) {
        cursorNext = at.next;
        listener({ retained: lines });
      } else if (at.next === plan.next) {
        throw new Error("Incomplete log tail in storage");
      }
    } catch (error) {
      if (active) {
        listener({ failure: asError(error) });
      }
    }
  }

  const handleChanged = (
    changes: Record<string, LogStorageChange>,
    area: string,
  ) => {
    if (!active || area !== "local" || !(LOG_INDEX_KEY in changes)) return;
    enqueue(sync);
  };

  onChanged.addListener(handleChanged);
  enqueue(sync);

  return () => {
    active = false;
    onChanged.removeListener(handleChanged);
  };
}

export async function readLogStorageStats(
  area: LogStorageArea | undefined = extensionApi()?.storage?.local,
): Promise<LogStorageStats | null> {
  if (!area) return null;
  const indexEntry = await area.get(LOG_INDEX_KEY);
  const index = parseIndex(indexEntry[LOG_INDEX_KEY]);
  if (index.total === 0) {
    return { lines: 0, maxLines: RETAINED_LINES, chunks: 0, bytes: 0 };
  }
  const lines = await readChunkRange(area, index.first, index.last);
  return {
    lines: index.total,
    maxLines: RETAINED_LINES,
    chunks: index.last - index.first + 1,
    bytes: lines.reduce((sum, line) => sum + line.length, 0),
  };
}
