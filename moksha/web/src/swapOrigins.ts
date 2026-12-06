const STORAGE_KEY = "moksha-swap-origins";

interface LocalStorageArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(values: Record<string, unknown>): Promise<void>;
}

export interface SwapOrigins {
  startedOn(swapId: string, origin: string, privateWindow: boolean): boolean;
  record(swapId: string, origin: string, privateWindow: boolean): Promise<void>;
}

export async function loadSwapOrigins(
  storage: LocalStorageArea,
): Promise<SwapOrigins> {
  const stored = (await storage.get(STORAGE_KEY))[STORAGE_KEY];
  if (
    stored !== undefined &&
    (stored === null ||
      typeof stored !== "object" ||
      Array.isArray(stored) ||
      !Object.values(stored).every((origin) => typeof origin === "string"))
  )
    throw new Error("The stored swap websites are not readable");
  const durable = new Map(
    Object.entries((stored ?? {}) as Record<string, string>),
  );
  const privateOnly = new Map<string, string>();
  let writing = Promise.resolve();

  return {
    startedOn: (swapId, origin, privateWindow) =>
      (privateWindow ? privateOnly.get(swapId) : durable.get(swapId)) ===
      origin,
    record(swapId, origin, privateWindow) {
      if (privateWindow) {
        privateOnly.set(swapId, origin);
        return Promise.resolve();
      }
      durable.set(swapId, origin);
      const written = writing.then(() =>
        storage.set({ [STORAGE_KEY]: Object.fromEntries(durable) }),
      );
      writing = written.catch(() => {});
      return written;
    },
  };
}
