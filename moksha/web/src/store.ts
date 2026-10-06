import { combineReducers, configureStore } from "@reduxjs/toolkit";
import {
  p2pReducer,
  ratesReducer,
  registerAppStore,
  rpcReducer,
  settingsReducer,
} from "gui-shared/store";
import { useSelector, type TypedUseSelectorHook } from "react-redux";
import { persistReducer, persistStore } from "redux-persist";
import localStorage from "redux-persist/lib/storage";
import browserSwapsReducer, {
  PERSISTED_BROWSER_SWAPS_FIELDS,
} from "./browserSwapsSlice";
import { migrateDefaultMakers } from "./browserTakerPersistence";
import browserTakerReducer, {
  PERSISTED_BROWSER_TAKER_FIELDS,
} from "./browserTakerSlice";

const persistedBrowserTakerReducer = persistReducer(
  {
    key: "moksha-browser-taker-v2",
    version: 3,
    storage: localStorage,
    whitelist: [...PERSISTED_BROWSER_TAKER_FIELDS],
    migrate: (state) => Promise.resolve(migrateDefaultMakers(state)),
  },
  browserTakerReducer,
);

const persistedSettingsReducer = persistReducer(
  {
    key: "moksha-shared-settings",
    storage: localStorage,
    whitelist: ["theme"],
  },
  settingsReducer,
);

const persistedBrowserSwapsReducer = persistReducer(
  {
    key: "moksha-browser-swap-view-v1",
    storage: localStorage,
    whitelist: [...PERSISTED_BROWSER_SWAPS_FIELDS],
  },
  browserSwapsReducer,
);

const rootReducer = combineReducers({
  rpc: rpcReducer,
  p2p: p2pReducer,
  rates: ratesReducer,
  settings: persistedSettingsReducer,
  browserTaker: persistedBrowserTakerReducer,
  browserSwaps: persistedBrowserSwapsReducer,
});

export const store = configureStore({
  reducer: rootReducer,
  middleware: (getDefaultMiddleware) =>
    getDefaultMiddleware({ serializableCheck: false }),
});

export const persistor = persistStore(store);

registerAppStore(store);

export type BrowserRootState = ReturnType<typeof store.getState>;

export const useBrowserSelector: TypedUseSelectorHook<BrowserRootState> =
  useSelector;
