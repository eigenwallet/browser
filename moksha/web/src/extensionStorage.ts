interface StorageArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}
interface StorageRequest {
  id: number;
  operation: string;
  key: unknown;
  value?: unknown;
}

export function extensionStorageBridge(
  area: StorageArea = (
    globalThis as unknown as { browser: { storage: { local: StorageArea } } }
  ).browser.storage.local,
): (worker: Worker) => void {
  let queue = Promise.resolve();
  const run = async ({ operation, key, value }: StorageRequest) => {
    if (typeof key !== "string" || !/^(file|cache):.+/.test(key))
      throw new Error("Invalid wallet storage key");
    const name = `moksha:${key}`;
    if (operation === "get") {
      const values = await area.get(name);
      return Object.hasOwn(values, name) ? values[name] : null;
    }
    if (operation === "set") {
      await area.set({ [name]: value });
      return null;
    }
    if (operation === "remove") {
      await area.remove(name);
      return null;
    }
    throw new Error("Unknown wallet storage operation");
  };
  return (worker) => {
    worker.addEventListener("message", (event) => {
      const request = (event.data as { storageRequest?: StorageRequest } | null)
        ?.storageRequest;
      if (!request) return;
      event.stopImmediatePropagation();
      const response = queue.then(() => run(request));
      queue = response.then(
        () => undefined,
        () => undefined,
      );
      void response
        .then(
          (value) => ({ ok: true, value }),
          (error: unknown) => ({ ok: false, error: String(error) }),
        )
        .then((result) => {
          worker.postMessage({
            storageResponse: { id: request.id, response: result },
          });
        });
    });
  };
}
