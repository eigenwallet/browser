const DATABASE = "moksha-wallet";
const LOST = "data-loss";
const PENDING_LOSS = `${DATABASE}:pending-loss`;
const FILES = "files";
const CACHES = "caches";
const CACHE_PREFIX = "moksha:cache:";
const BLOB_BYTES = 64 * 1024 * 1024;
const storeFor = (key: string) =>
  key.startsWith(CACHE_PREFIX) ? CACHES : FILES;

export class WalletStoreLostError extends Error {
  constructor() {
    super("The wallet store was lost and the browser rebuilt it empty");
  }
}

let opened: Promise<IDBDatabase> | null = null;
let lossReported = false;

function lost(event: IDBVersionChangeEvent): boolean {
  const reason = (event as unknown as { dataLoss?: string }).dataLoss;
  return reason === "total";
}

function database(): Promise<IDBDatabase> {
  if (opened) return opened;
  let blocked = false;
  const forget = () => {
    if (opened === current) opened = null;
  };
  const current = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 2);
    request.onupgradeneeded = (event) => {
      if (lost(event)) {
        lossReported = true;
        try {
          localStorage.setItem(PENDING_LOSS, "1");
        } catch (error) {
          console.warn("Could not save the pending wallet loss report", error);
        }
      } else {
        try {
          lossReported ||= localStorage.getItem(PENDING_LOSS) === "1";
        } catch (error) {
          request.transaction!.abort();
          reject(error);
          return;
        }
      }
      if (lossReported) {
        request.result.createObjectStore(LOST);
        return;
      }
      for (const store of [FILES, CACHES])
        request.result.createObjectStore(store);
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) {
        forget();
        db.close();
        return;
      }
      if (db.objectStoreNames.contains(LOST)) {
        lossReported = true;
        try {
          localStorage.removeItem(PENDING_LOSS);
        } catch (error) {
          console.warn("Could not clear the pending wallet loss report", error);
        }
      }
      if (lossReported) {
        db.close();
        reject(new WalletStoreLostError());
        return;
      }
      db.onclose = forget;
      db.onversionchange = () => {
        db.close();
        forget();
      };
      resolve(db);
    };
    request.onerror = () => {
      forget();
      reject(request.error ?? new Error("the wallet store did not open"));
    };
    request.onblocked = () => {
      blocked = true;
      reject(new Error("the wallet store is blocked by another connection"));
    };
  });
  opened = current;
  void current.catch(() => {
    if (!blocked) forget();
  });
  return current;
}

export async function forgetLostWalletStore(): Promise<void> {
  try {
    await database();
    return;
  } catch (error) {
    if (!(error instanceof WalletStoreLostError)) throw error;
  }
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DATABASE);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () =>
      reject(new Error("the wallet store is blocked by another connection"));
  });
  lossReported = false;
}

async function transact<T>(
  name: string,
  mode: IDBTransactionMode,
  body: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await database();
  return await new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(name, mode, { durability: "strict" });
    const request = body(transaction.objectStore(name));
    const failure = () =>
      reject(
        request.error ??
          transaction.error ??
          new Error("the wallet store could not finish its transaction"),
      );
    transaction.onabort = failure;
    transaction.onerror = failure;
    transaction.oncomplete = () => resolve(request.result);
  });
}

export interface WalletStorageArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}

export function walletStore(): WalletStorageArea {
  return {
    async get(key: string) {
      const value = await transact<unknown>(storeFor(key), "readonly", (store) =>
        store.get(key),
      );
      if (value === undefined) return {};
      if (value === null)
        throw new Error(`The wallet store could not read ${key}`);
      if (value instanceof Blob)
        return { [key]: new Uint8Array(await value.arrayBuffer()) };
      return { [key]: value };
    },
    async set(items: Record<string, unknown>) {
      for (const [key, value] of Object.entries(items))
        await transact(storeFor(key), "readwrite", (store) =>
          store.put(
            value instanceof Uint8Array && value.byteLength > BLOB_BYTES
              ? new Blob([value as BlobPart])
              : value,
            key,
          ),
        );
    },
    async remove(key: string) {
      await transact(storeFor(key), "readwrite", (store) => store.delete(key));
    },
  };
}

export function engineStorageArea(): WalletStorageArea | undefined {
  return import.meta.env.VITE_EXTENSION_BROWSER === "chrome"
    ? walletStore()
    : undefined;
}
