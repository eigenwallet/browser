declare global {
  var mokshaExtensionStorage: (
    operation: string,
    key: string,
    value: unknown,
  ) => Promise<unknown>;
  var mokshaAppendLogs: (lines: string[]) => Promise<void>;
  var mokshaAppendLogsSync: (lines: string[]) => void;
}

declare const __MOKSHA_WORKER_STORAGE_TIMEOUT_MS__: number;

interface PendingRequest<T> {
  resolve(value: T): void;
  reject(error: Error): void;
  timeout: ReturnType<typeof setTimeout>;
}

const pendingStorage = new Map<number, PendingRequest<unknown>>();
const pendingLogs = new Map<number, PendingRequest<void>>();
let nextStorageId = 0;
let nextLogId = 0;

globalThis.mokshaExtensionStorage = (operation, key, value) =>
  new Promise((resolve, reject) => {
    const id = ++nextStorageId;
    const timeout = setTimeout(() => {
      pendingStorage.delete(id);
      postMessage({ storageTimeout: { operation, key } });
      reject(new Error("Extension storage did not acknowledge the request"));
    }, __MOKSHA_WORKER_STORAGE_TIMEOUT_MS__);
    pendingStorage.set(id, { resolve, reject, timeout });
    postMessage({ storageRequest: { id, operation, key, value } });
  });

globalThis.mokshaAppendLogs = (lines) =>
  new Promise((resolve, reject) => {
    const id = ++nextLogId;
    const timeout = setTimeout(() => {
      pendingLogs.delete(id);
      reject(new Error("Log storage did not acknowledge the batch"));
    }, 30_000);
    pendingLogs.set(id, { resolve, reject, timeout });
    postMessage({ appendLogsRequest: { id, lines } });
  });

globalThis.mokshaAppendLogsSync = (lines) => {
  postMessage({ appendLogsRequest: { lines } });
};

self.addEventListener("message", (event: MessageEvent) => {
  if (event.data?.storageResponse) {
    event.stopImmediatePropagation();
    const { id, response } = event.data.storageResponse;
    const request = pendingStorage.get(id);
    if (!request) return;
    pendingStorage.delete(id);
    clearTimeout(request.timeout);
    if (response?.ok === true) request.resolve(response.value);
    else if (response?.ok === false && typeof response.error === "string")
      request.reject(new Error(response.error));
    else request.reject(new Error("Invalid extension storage response"));
    return;
  }

  if (event.data?.appendLogsResponse) {
    event.stopImmediatePropagation();
    const { id, response } = event.data.appendLogsResponse;
    const request = pendingLogs.get(id);
    if (!request) return;
    pendingLogs.delete(id);
    clearTimeout(request.timeout);
    if (response?.ok === true) request.resolve();
    else if (response?.ok === false && typeof response.error === "string")
      request.reject(new Error(response.error));
    else request.reject(new Error("Invalid log storage response"));
  }
});

const url = new URL("worker.js", import.meta.url);
url.search = new URL(import.meta.url).search;
await import(url.href);

export {};
