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
import { loadExtensionSettingsStorage } from "./extensionSettingsStorage";
import browserSwapsReducer, {
  PERSISTED_BROWSER_SWAPS_FIELDS,
} from "./browserSwapsSlice";
import browserTakerReducer, {
  bitcoinWalletStatusReceived,
  PERSISTED_BROWSER_TAKER_FIELDS,
} from "./browserTakerSlice";
import { extensionSnapshotReceived } from "./extensionProtocol";

const settingsStorage = import.meta.env.VITE_FIREFOX_EXTENSION === true
  ? await loadExtensionSettingsStorage([
      "persist:moksha-browser-taker-v3",
      "persist:moksha-shared-settings",
      "persist:moksha-browser-swap-view-v1",
    ])
  : localStorage;

const persistedBrowserTakerReducer = persistReducer(
  {
    key: "moksha-browser-taker-v3",
    version: 3,
    storage: settingsStorage,
    whitelist: [...PERSISTED_BROWSER_TAKER_FIELDS],
  },
  browserTakerReducer,
);

const persistedSettingsReducer = persistReducer(
  {
    key: "moksha-shared-settings",
    storage: settingsStorage,
    whitelist: ["theme"],
  },
  settingsReducer,
);

const persistedBrowserSwapsReducer = persistReducer(
  {
    key: "moksha-browser-swap-view-v1",
    storage: settingsStorage,
    whitelist: [...PERSISTED_BROWSER_SWAPS_FIELDS],
  },
  browserSwapsReducer,
);

const combinedReducer = combineReducers({
  rpc: rpcReducer,
  p2p: p2pReducer,
  rates: ratesReducer,
  settings: persistedSettingsReducer,
  browserTaker: persistedBrowserTakerReducer,
  browserSwaps: persistedBrowserSwapsReducer,
});

function mergeSnapshot<T extends object>(state: T, snapshot: Partial<T>): T {
  const next = { ...state };
  for (const key of Object.keys(snapshot) as (keyof T)[]) {
    const value = snapshot[key] as T[keyof T];
    if (JSON.stringify(state[key]) !== JSON.stringify(value)) next[key] = value;
  }
  return next;
}

export const store = configureStore({
  reducer: (
    state: ReturnType<typeof combinedReducer> | undefined,
    action: Parameters<typeof combinedReducer>[1],
  ) => {
    const next = combinedReducer(state, action);
    if (!extensionSnapshotReceived.match(action)) return next;
    const bitcoin = action.payload.browserTaker.bitcoin;
    const taker = bitcoin !== null &&
      JSON.stringify(next.browserTaker.bitcoin) !== JSON.stringify(bitcoin)
      ? browserTakerReducer(next.browserTaker, bitcoinWalletStatusReceived(bitcoin))
      : next.browserTaker;
    return {
      ...next,
      browserTaker: mergeSnapshot({ ...next.browserTaker, ...taker }, {
        ...action.payload.browserTaker,
        pastSwapsNextOffset:
          action.payload.browserTaker.pastSwapsNextOffset === null
            ? undefined
            : action.payload.browserTaker.pastSwapsNextOffset,
      }),
      browserSwaps: mergeSnapshot(
        next.browserSwaps,
        action.payload.browserSwaps,
      ),
      rpc: {
        ...next.rpc,
        state: {
          ...next.rpc.state,
          approvalRequests: action.payload.approvals,
        },
      },
    };
  },
  middleware: (getDefaultMiddleware) =>
    getDefaultMiddleware({ serializableCheck: false }),
});

export const persistor = persistStore(store);

registerAppStore(store);

export type BrowserRootState = ReturnType<typeof store.getState>;

export const useBrowserSelector: TypedUseSelectorHook<BrowserRootState> =
  useSelector;
