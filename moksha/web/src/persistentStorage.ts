export type PersistentStoragePermission =
  | "granted"
  | "required"
  | "unavailable";

export async function readPersistentStoragePermission(): Promise<PersistentStoragePermission> {
  const storage = navigator.storage;
  if (storage?.persisted == null) {
    return "unavailable";
  }

  if (await storage.persisted()) {
    return "granted";
  }

  return storage.persist == null ? "unavailable" : "required";
}

export function requestPersistentStorage(): Promise<boolean> {
  if (navigator.storage?.persist == null) {
    return Promise.resolve(false);
  }

  return navigator.storage.persist().then(
    (granted) => granted,
    (error: unknown) => {
      throw error instanceof Error ? error : new Error(String(error));
    },
  );
}
