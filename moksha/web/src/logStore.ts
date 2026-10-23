import type { TauriLogEvent } from "gui-shared/models";
import { getLinesOfString } from "gui-shared/utils";
import { indexedDbLogArchive, sessionLogArchive } from "./logArchive";
import { extensionApi } from "./extensionApi";

export const RETAINED_LINES = 10_000;

const FLUSH_INTERVAL_MS = 1000;

export interface LogArchive {
  append(lines: string[], retain: number): Promise<void>;

  readAll(): Promise<string[]>;
}

export type LogUpdate =
  | { retained: string[] }
  | { appended: string[] }
  | { failure: Error };

export interface LogStore {
  record(event: TauriLogEvent): void;

  observe(listener: (update: LogUpdate) => void): () => void;

  flush(): Promise<void>;
}

export function createLogStore(
  archive: LogArchive,
  retain: number = RETAINED_LINES,
  flushIntervalMs: number = FLUSH_INTERVAL_MS,
): LogStore {
  let pending: string[] = [];
  let scheduled: ReturnType<typeof setTimeout> | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  const listeners = new Set<(update: LogUpdate) => void>();

  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = queue.then(operation);
    queue = result.catch(() => undefined);
    return result;
  }

  function notify(update: LogUpdate): void {
    for (const listener of listeners) {
      listener(update);
    }
  }

  function flush(): Promise<void> {
    if (scheduled != null) {
      clearTimeout(scheduled);
      scheduled = null;
    }

    return enqueue(async () => {
      const batch = pending;
      pending = [];
      if (batch.length === 0) {
        return;
      }

      try {
        await archive.append(batch, retain);
      } catch (error) {
        notify({ failure: asError(error) });
        return;
      }

      notify({ appended: batch });
    });
  }

  return {
    record(event) {
      const lines = getLinesOfString(event.buffer);
      if (lines.length === 0) {
        return;
      }

      pending = pending.concat(lines);
      if (pending.length > retain) {
        pending = pending.slice(-retain);
      }

      scheduled ??= setTimeout(() => {
        scheduled = null;
        void flush();
      }, flushIntervalMs);
    },

    observe(listener) {
      let active = true;

      void flush();

      void enqueue(async () => {
        let stored: string[];
        try {
          stored = await archive.readAll();
        } catch (error) {
          if (active) {
            listener({ failure: asError(error) });
          }
          return;
        }

        if (!active) {
          return;
        }

        listener({ retained: stored });
        listeners.add(listener);
      });

      return () => {
        active = false;
        listeners.delete(listener);
      };
    },

    flush,
  };
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

export const browserLogs = createLogStore(
  import.meta.env.VITE_FIREFOX_EXTENSION === true &&
    extensionApi().extension.inIncognitoContext
    ? sessionLogArchive()
    : indexedDbLogArchive(),
);
