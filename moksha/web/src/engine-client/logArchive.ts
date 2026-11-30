import type { LogArchive } from "./logStore";
import { extensionApi } from "@/shared/lib/extensionApi";

const DATABASE_NAME = "moksha-logs";
const DATABASE_VERSION = 1;

const LINE_STORE = "lines";

export function indexedDbLogArchive(): LogArchive {
  let connection: Promise<IDBDatabase> | null = null;

  function database(): Promise<IDBDatabase> {
    connection ??= new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        reject(
          new Error("This browser has no IndexedDB, so it cannot keep a log"),
        );
        return;
      }

      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(LINE_STORE, { autoIncrement: true });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(requestError(request, "Failed to open the log database"));
      request.onblocked = () =>
        reject(new Error("Another tab is holding an older log database open"));
    }).catch((error: unknown) => {
      connection = null;
      throw error;
    });

    return connection;
  }

  return {
    async append(lines, retain) {
      const transaction = (await database()).transaction(
        LINE_STORE,
        "readwrite",
      );
      const store = transaction.objectStore(LINE_STORE);
      for (const line of lines) {
        store.add(line);
      }
      trim(store, retain);
      await completed(transaction);
    },

    async readAll() {
      const transaction = (await database()).transaction(
        LINE_STORE,
        "readonly",
      );
      const request = transaction.objectStore(LINE_STORE).getAll();
      await completed(transaction);
      return request.result as string[];
    },
  };
}

export function sessionLogArchive(): LogArchive {
  const storage = extensionApi().storage.session;
  const CHUNK_LINES = 500;
  const INDEX_KEY = "moksha:log:index";
  const chunkKey = (n: number) => `moksha:log:${n}`;
  type Index = { first: number; last: number; total: number };
  let queue: Promise<unknown> = Promise.resolve();

  async function index(): Promise<Index> {
    const stored = (await storage.get(INDEX_KEY))[INDEX_KEY] as
      Index | undefined;
    return stored ?? { first: 0, last: 0, total: 0 };
  }
  async function chunk(n: number): Promise<string[]> {
    return (
      ((await storage.get(chunkKey(n)))[chunkKey(n)] as string[] | undefined) ??
      []
    );
  }

  function serialized<T>(operation: () => Promise<T>): Promise<T> {
    const result = queue.then(operation);
    queue = result.catch(() => undefined);
    return result;
  }

  return {
    append(lines, retain) {
      return serialized(async () => {
        const at = await index();
        let current = await chunk(at.last);
        const writes: Record<string, unknown> = {};
        for (const line of lines) {
          if (current.length === CHUNK_LINES) {
            writes[chunkKey(at.last)] = current;
            at.last += 1;
            current = [];
          }
          current.push(line);
        }
        writes[chunkKey(at.last)] = current;
        at.total += lines.length;

        const dropped: string[] = [];
        while (at.first < at.last) {
          const oldest =
            chunkKey(at.first) in writes
              ? (writes[chunkKey(at.first)] as string[])
              : await chunk(at.first);
          if (at.total - oldest.length < retain) break;
          at.total -= oldest.length;
          delete writes[chunkKey(at.first)];
          dropped.push(chunkKey(at.first));
          at.first += 1;
        }
        const oldest =
          chunkKey(at.first) in writes
            ? (writes[chunkKey(at.first)] as string[])
            : await chunk(at.first);
        const excess = at.total - retain;
        if (excess > 0) {
          writes[chunkKey(at.first)] = oldest.slice(excess);
          at.total -= excess;
        }

        await storage.set({ ...writes, [INDEX_KEY]: at });
        if (dropped.length > 0) await storage.remove(dropped);
      });
    },

    readAll() {
      return serialized(async () => {
        const at = await index();
        const keys = [];
        for (let n = at.first; n <= at.last; n += 1) keys.push(chunkKey(n));
        const stored = await storage.get(keys);
        return keys.flatMap(
          (key) => (stored[key] as string[] | undefined) ?? [],
        );
      });
    },
  };
}

function trim(store: IDBObjectStore, retain: number): void {
  const counted = store.count();
  counted.onsuccess = () => {
    const excess = counted.result - retain;
    if (excess <= 0) {
      return;
    }

    const cursor = store.openKeyCursor();
    let advanced = false;
    cursor.onsuccess = () => {
      const position = cursor.result;
      if (position == null) {
        return;
      }
      if (!advanced) {
        advanced = true;
        position.advance(excess);
        return;
      }
      store.delete(IDBKeyRange.upperBound(position.key, true));
    };
  };
}

function completed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () =>
      reject(transactionError(transaction, "was aborted"));
    transaction.onerror = () => reject(transactionError(transaction, "failed"));
  });
}

function transactionError(transaction: IDBTransaction, what: string): Error {
  return new Error(
    `The log database transaction ${what}: ${describe(transaction.error)}`,
  );
}

function requestError(request: IDBRequest, context: string): Error {
  return new Error(`${context}: ${describe(request.error)}`);
}

function describe(error: DOMException | null): string {
  return error == null ? "no reason given" : `${error.name}: ${error.message}`;
}
