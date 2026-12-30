import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

function fixture() {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    setItem: (key: string, value: string) => storage.set(key, value),
    getItem: (key: string) => storage.get(key) ?? null,
    removeItem: (key: string) => storage.delete(key),
  });
  const stores = new Set<string>();
  const request = {
    result: {
      createObjectStore: (name: string) => stores.add(name),
      objectStoreNames: { contains: (name: string) => stores.has(name) },
      close: vi.fn(),
    },
    transaction: { abort: vi.fn() },
    error: new Error("upgrade aborted"),
    onupgradeneeded: (_event: { dataLoss: string }) => {},
    onerror: () => {},
    onsuccess: () => {},
  };
  vi.stubGlobal("indexedDB", { open: () => request });
  return { request, storage, stores };
}

it.each(["reload", "quota"])("keeps a loss report after an aborted upgrade and %s", async (mode) => {
  const { request, storage, stores } = fixture();
  if (mode === "quota") {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("quota exceeded");
    });
  }
  const before = await import("./walletStore");
  const first = before.walletStore().get("file");
  request.onupgradeneeded({ dataLoss: "total" });
  expect([...stores]).toEqual(["data-loss"]);
  stores.clear();
  request.onerror();
  await expect(first).rejects.toThrow("upgrade aborted");

  if (mode === "reload") vi.resetModules();
  const after = await import("./walletStore");
  const next = after.walletStore().get("file");
  request.onupgradeneeded({ dataLoss: "none" });
  expect([...stores]).toEqual(["data-loss"]);
  expect(storage.size).toBe(mode === "reload" ? 1 : 0);
  request.onsuccess();
  await expect(next).rejects.toBeInstanceOf(after.WalletStoreLostError);
  expect(storage.size).toBe(0);
});

it("does not create wallet stores when the pending report cannot be read", async () => {
  const { request, stores } = fixture();
  vi.spyOn(localStorage, "getItem").mockImplementation(() => {
    throw new Error("storage denied");
  });
  const { walletStore } = await import("./walletStore");
  const read = walletStore().get("file");
  request.onupgradeneeded({ dataLoss: "none" });
  expect(request.transaction.abort).toHaveBeenCalledOnce();
  expect(stores.size).toBe(0);
  request.onerror();
  await expect(read).rejects.toThrow("storage denied");
});

it("gives up only a store that is lost", async () => {
  const { request, stores } = fixture();
  const deleteDatabase = vi.fn(() => {
    const deletion = { onsuccess: () => {} };
    queueMicrotask(() => deletion.onsuccess());
    return deletion;
  });
  Object.assign(indexedDB, { deleteDatabase });
  const { forgetLostWalletStore } = await import("./walletStore");
  const healthy = forgetLostWalletStore();
  request.onsuccess();
  await healthy;
  expect(deleteDatabase).not.toHaveBeenCalled();

  vi.resetModules();
  const lost = await import("./walletStore");
  const forgotten = lost.forgetLostWalletStore();
  stores.add("data-loss");
  request.onsuccess();
  await forgotten;
  expect(deleteDatabase).toHaveBeenCalledWith("moksha-wallet");
});

it("stores a file over Chrome's value limit as a blob", async () => {
  const { request, stores } = fixture();
  stores.add("files");
  const records = new Map<string, unknown>();
  Object.assign(request.result, {
    transaction: () => {
      const transaction = {
        oncomplete: () => {},
        objectStore: () => ({
          put: (value: unknown, key: string) => {
            records.set(key, value);
            return {};
          },
          get: (key: string) => ({ result: records.get(key) }),
        }),
      };
      queueMicrotask(() => transaction.oncomplete());
      return transaction;
    },
  });
  const { walletStore } = await import("./walletStore");
  const store = walletStore();
  const small = new Uint8Array([1, 2]);
  const large = new Uint8Array(64 * 1024 * 1024 + 1).fill(7);
  const writes = store.set({ small, large });
  request.onsuccess();
  await writes;
  expect(records.get("small")).toBe(small);
  expect(records.get("large")).toBeInstanceOf(Blob);
  const read = (await store.get("large")).large as Uint8Array;
  expect(Buffer.compare(read, large)).toBe(0);
});
