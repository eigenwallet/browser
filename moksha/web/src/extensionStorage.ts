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
): (worker: Worker) => () => Promise<void> {
  let queue = Promise.resolve();
  let connected = false;
  const run = async ({ operation, key, value }: StorageRequest) => {
    if (typeof key !== "string" || !/^(file|cache):.+/.test(key))
      throw new Error("Invalid wallet storage key");
    const name = `moksha:${key}`;
    if (operation === "get") {
      const values = await area.get(name);
      connected = true;
      return Object.hasOwn(values, name) ? values[name] : null;
    }
    if (operation !== "set" && operation !== "remove")
      throw new Error("Unknown wallet storage operation");
    if (!connected) {
      await area.get(name);
      connected = true;
    }
    if (operation === "set") await area.set({ [name]: value });
    else await area.remove(name);
    return null;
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
    return () => queue;
  };
}
