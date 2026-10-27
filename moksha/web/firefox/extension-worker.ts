declare global {
  var mokshaExtensionStorage: (
    operation: string,
    key: string,
    value: unknown,
  ) => Promise<unknown>;
}

interface PendingStorageRequest {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timeout: ReturnType<typeof setTimeout>;
}

const pending = new Map<number, PendingStorageRequest>();
let nextId = 0;

globalThis.mokshaExtensionStorage = (operation, key, value) =>
  new Promise((resolve, reject) => {
    const id = ++nextId;
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(new Error("Extension storage did not acknowledge the request"));
    }, 30_000);
    pending.set(id, { resolve, reject, timeout });
    postMessage({ storageRequest: { id, operation, key, value } });
  });

self.addEventListener("message", (event: MessageEvent) => {
  if (!event.data?.storageResponse) return;
  event.stopImmediatePropagation();
  const { id, response } = event.data.storageResponse;
  const request = pending.get(id);
  if (!request) return;
  pending.delete(id);
  clearTimeout(request.timeout);
  if (response?.ok === true) request.resolve(response.value);
  else if (response?.ok === false && typeof response.error === "string")
    request.reject(new Error(response.error));
  else request.reject(new Error("Invalid extension storage response"));
});

const url = new URL("worker.js", import.meta.url);
url.search = new URL(import.meta.url).search;
await import(url.href);

export {};
