import type { LogArchive } from "./logStore";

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
