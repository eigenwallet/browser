import { afterEach, expect, it, vi } from "vitest";
import { loadExtensionSettingsStorage } from "./extensionSettingsStorage";

afterEach(() => vi.unstubAllGlobals());

it("persists only namespaced preferences and preserves wallet files", async () => {
  const values: Record<string, unknown> = { "moksha:file:wallet": "untouched" };
  vi.stubGlobal("browser", {
    storage: {
      local: {
        get: async (keys: string[]) =>
          Object.fromEntries(keys.map((key) => [key, values[key]])),
        set: async (items: Record<string, unknown>) => {
          Object.assign(values, items);
        },
        remove: async (key: string) => {
          delete values[key];
        },
      },
    },
  });
  const storage = await loadExtensionSettingsStorage(["theme"]);
  expect(await storage.getItem("theme")).toBeNull();
  const theme = JSON.stringify({ theme: JSON.stringify("dark") });
  await storage.setItem("theme", theme);
  const restarted = await loadExtensionSettingsStorage(["theme"]);
  expect(await restarted.getItem("theme")).toBe(theme);
  expect(values["moksha:settings:theme"]).toBe(theme);
  await restarted.removeItem("theme");
  expect(values).toEqual({ "moksha:file:wallet": "untouched" });
});

it.each([
  ["storage failure", new Error("Storage unavailable")],
  ["wrong type", 123],
  ["invalid JSON", "{"],
  ["invalid field JSON", JSON.stringify({ endpoints: "{" })],
  ["invalid root", "null"],
])("stops before creating a persistor after %s", async (_, value) => {
  const set = vi.fn();
  vi.stubGlobal("browser", {
    storage: {
      local: {
        get: async () => {
          if (value instanceof Error) throw value;
          return { "moksha:settings:config": value };
        },
        set,
      },
    },
  });
  await expect(loadExtensionSettingsStorage(["config"])).rejects.toThrow();
  expect(set).not.toHaveBeenCalled();
});

it("writes one preference in the order it was asked, however storage settles", async () => {
  const written: string[] = [];
  const settle: (() => void)[] = [];
  const local = {
    get: vi.fn(async () => ({})),
    set: vi.fn(
      (values: Record<string, unknown>) =>
        new Promise<void>((resolve) => {
          settle.push(() => {
            written.push(String(Object.values(values)[0]));
            resolve();
          });
        }),
    ),
    remove: vi.fn(async () => {}),
  };
  vi.stubGlobal("browser", { storage: { local } });
  const storage = await loadExtensionSettingsStorage([]);

  const first = storage.setItem("wallet", "old");
  const second = storage.setItem("wallet", "new");
  const tick = () => new Promise((resolve) => setTimeout(resolve));
  await tick();
  expect(settle).toHaveLength(1);
  settle.shift()!();
  await first;
  await tick();
  settle.shift()!();
  await second;

  expect(written).toEqual(["old", "new"]);
  vi.unstubAllGlobals();
});
