import {
  combineReducers,
  configureStore,
  Middleware,
  ReducersMapObject,
  StoreEnhancer,
} from "@reduxjs/toolkit";
import { persistReducer, persistStore, Storage } from "redux-persist";
import sessionStorage from "redux-persist/lib/storage/session";
import { reducers } from "#store/combinedReducer.ts";
import { registerAppStore } from "./appStore";

export interface AppStoreOptions {
  restartPersistentStorage: Storage;

  extraReducers?: ReducersMapObject;

  extraMiddleware?: Middleware[];
}

let remoteDevToolsEnhancer: StoreEnhancer | undefined;

if (import.meta.env.DEV) {
  console.log(
    "Development mode detected, attempting to enable Redux DevTools Remote...",
  );
  try {
    const { devToolsEnhancer } = await import("@redux-devtools/remote");
    remoteDevToolsEnhancer = devToolsEnhancer({
      name: "UnstoppableSwap_RemoteInstance",
      realtime: true,
      hostname: "localhost",
      port: 8098,
    });
    console.log("Redux DevTools Remote enhancer is ready.");
  } catch (e) {
    console.warn("Could not enable Redux DevTools Remote.", e);
    remoteDevToolsEnhancer = undefined;
  }
}

export function createAppStore({
  restartPersistentStorage,
  extraReducers,
  extraMiddleware = [],
}: AppStoreOptions) {
  const rootPersistConfig = {
    key: "gui-global-state-store",
    storage: sessionStorage,
    blacklist: [
      "settings",
      "conversations",
      "alerts",
      "logs",
      ...Object.keys(extraReducers ?? {}),
    ],
  };

  const settingsPersistConfig = {
    key: "settings",
    storage: restartPersistentStorage,
  };

  const conversationsPersistConfig = {
    key: "conversations",
    storage: restartPersistentStorage,
  };

  const alertsPersistConfig = {
    key: "alerts",
    storage: restartPersistentStorage,
  };

  const rootReducer = combineReducers({
    ...reducers,
    settings: persistReducer(settingsPersistConfig, reducers.settings),
    conversations: persistReducer(
      conversationsPersistConfig,
      reducers.conversations,
    ),
    alerts: persistReducer(alertsPersistConfig, reducers.alerts),
    ...extraReducers,
  });

  const persistedReducer = persistReducer(rootPersistConfig, rootReducer);

  const store = configureStore({
    reducer: persistedReducer,
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware({
        serializableCheck: false,
      }).prepend(...extraMiddleware),
    enhancers: (getDefaultEnhancers) => {
      const defaultEnhancers = getDefaultEnhancers();
      return remoteDevToolsEnhancer
        ? defaultEnhancers.concat(remoteDevToolsEnhancer)
        : defaultEnhancers;
    },
  });

  const persistor = persistStore(store);

  registerAppStore(store);

  return { store, persistor };
}

export type AppStore = ReturnType<typeof createAppStore>["store"];

export type SharedRootState = ReturnType<AppStore["getState"]>;

export type SharedDispatch = AppStore["dispatch"];
