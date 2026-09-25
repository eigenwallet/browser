import { LazyStore } from "@tauri-apps/plugin-store";
import { createAppStore } from "gui-shared/store";
import { createMainListeners } from "store/middleware/storeListener";

// Use Tauri's store plugin for persistent settings
const tauriStore = new LazyStore("settings.bin");

// Helper to adapt Tauri storage to redux-persist (expects stringified JSON)
const createTauriStorage = () => ({
  getItem: async (key: string): Promise<string | null> => {
    const value = await tauriStore.get<unknown>(key); // Use generic get
    return value == null ? null : JSON.stringify(value);
  },
  setItem: async (key: string, value: string): Promise<void> => {
    try {
      await tauriStore.set(key, JSON.parse(value));
      await tauriStore.save();
    } catch (err) {
      console.error(
        `Error parsing or setting item "${key}" in Tauri store:`,
        err,
      );
    }
  },
  removeItem: async (key: string): Promise<void> => {
    await tauriStore.delete(key);
    await tauriStore.save();
  },
});

export const { store, persistor } = createAppStore({
  restartPersistentStorage: createTauriStorage(),
  extraMiddleware: [createMainListeners().middleware],
});

// TypeScript type definitions for easier use of the store in the application
export type AppDispatch = typeof store.dispatch;
export type RootState = ReturnType<typeof store.getState>;
