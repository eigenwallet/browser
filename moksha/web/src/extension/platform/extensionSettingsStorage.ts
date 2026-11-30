import { extensionApi } from "@/shared/lib/extensionApi";

export async function loadExtensionSettingsStorage(keys: string[]) {
  const local = extensionApi().storage.local;
  const name = (key: string) => `moksha:settings:${key}`;
  const stored = await local.get(keys.map(name));
  const loaded = new Map<string, string | null>();
  for (const key of keys) {
    const value = stored[name(key)];
    if (value === undefined) {
      loaded.set(key, null);
      continue;
    }
    if (typeof value !== "string")
      throw new Error(`Invalid saved preference: ${key}`);
    const fields: unknown = parsePreference(value, key);
    if (
      fields === null ||
      typeof fields !== "object" ||
      Array.isArray(fields)
    ) {
      throw new Error(`Invalid saved preferences: ${key}`);
    }
    for (const field of Object.values(fields)) {
      if (typeof field !== "string")
        throw new Error(`Invalid saved preference field: ${key}`);
      parsePreference(field, key);
    }
    loaded.set(key, value);
  }
  return {
    async getItem(key: string): Promise<string | null> {
      const value = loaded.get(key);
      if (value === undefined)
        throw new Error(`Preference was not loaded: ${key}`);
      return value;
    },
    async setItem(key: string, value: string): Promise<void> {
      await local.set({ [name(key)]: value });
      loaded.set(key, value);
    },
    async removeItem(key: string): Promise<void> {
      await local.remove(name(key));
      loaded.set(key, null);
    },
  };
}

function parsePreference(value: string, key: string): unknown {
  try {
    return JSON.parse(value);
  } catch (cause) {
    throw new Error(`Could not read saved extension preferences (${key}).`, {
      cause,
    });
  }
}
