import {
  combineReducers,
  configureStore,
  type Middleware,
  type UnknownAction,
} from "@reduxjs/toolkit";
import {
  p2pReducer,
  ratesReducer,
  registerAppStore,
  rpcReducer,
  settingsReducer,
} from "gui-shared/store";
import {
  isPendingLockBitcoinApprovalEvent,
  type SwapDriverTransition,
} from "gui-shared/models";
import { useSelector, type TypedUseSelectorHook } from "react-redux";
import { persistReducer, persistStore } from "redux-persist";
import localStorage from "redux-persist/lib/storage";
import { loadExtensionSettingsStorage } from "./extensionSettingsStorage";
import browserSwapsReducer, {
  PERSISTED_BROWSER_SWAPS_FIELDS,
  swapDriverTransitionReceived,
} from "./browserSwapsSlice";
import browserTakerReducer, {
  bitcoinWalletStatusReceived,
  PERSISTED_BROWSER_TAKER_FIELDS,
} from "./browserTakerSlice";
import { extensionSnapshotReceived } from "./extensionProtocol";
import { extensionRole } from "./extensionRole";
import { WALLET_UI_LOCAL, walletUiStateReceived } from "./walletUiProtocol";

const settingsStorage =
  extensionRole === "ui"
    ? {
        getItem: refuseStorage,
        setItem: refuseStorage,
        removeItem: refuseStorage,
      }
    : import.meta.env.VITE_FIREFOX_EXTENSION === true
      ? await loadExtensionSettingsStorage([
          "persist:moksha-browser-taker-v3",
          "persist:moksha-shared-settings",
          "persist:moksha-browser-swap-view-v1",
        ])
      : localStorage;

function refuseStorage(): never {
  throw new Error("Only the extension's background page saves settings");
}

type SettingsWrite = { value: string; done: Promise<void> };
const latestWrites = new Map<string, SettingsWrite>();
const trackedStorage = {
  getItem: (key: string) => settingsStorage.getItem(key),
  setItem: (key: string, value: string) => {
    const done = Promise.resolve(settingsStorage.setItem(key, value));
    latestWrites.set(key, { value, done });
    return done;
  },
  removeItem: (key: string) => settingsStorage.removeItem(key),
};

const persistedBrowserTakerReducer = persistReducer(
  {
    key: "moksha-browser-taker-v3",
    version: 3,
    storage: trackedStorage,
    whitelist: [...PERSISTED_BROWSER_TAKER_FIELDS],
  },
  browserTakerReducer,
);

const persistedSettingsReducer = persistReducer(
  {
    key: "moksha-shared-settings",
    storage: trackedStorage,
    whitelist: ["theme"],
  },
  settingsReducer,
);

const persistedBrowserSwapsReducer = persistReducer(
  {
    key: "moksha-browser-swap-view-v1",
    storage: trackedStorage,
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

type CombinedState = ReturnType<typeof combinedReducer>;

let forwardToOwner: ((action: UnknownAction) => void) | null = null;

export function setWalletUiForwarding(
  forward: (action: UnknownAction) => void,
) {
  forwardToOwner = forward;
}

const walletUiForwarding: Middleware = () => (next) => (action) => {
  if (
    extensionRole === "ui" &&
    isPlainAction(action) &&
    !walletUiStateReceived.match(action) &&
    (action.meta as Record<string, unknown> | undefined)?.[WALLET_UI_LOCAL] !==
      true
  ) {
    if (forwardToOwner === null)
      throw new Error("This wallet tab is not connected to the extension");
    forwardToOwner(action);
  }
  return next(action);
};

function isPlainAction(
  action: unknown,
): action is UnknownAction & { meta?: unknown } {
  return (
    typeof action === "object" &&
    action !== null &&
    typeof (action as { type?: unknown }).type === "string"
  );
}

function replaceStable(
  current: Record<string, unknown>,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(incoming)) {
    next[key] =
      JSON.stringify(current[key]) === JSON.stringify(value)
        ? current[key]
        : value;
  }
  return next;
}

function withoutOfferOfEndedDriver(
  state: CombinedState,
  { swap_id, transition }: SwapDriverTransition,
): CombinedState {
  if (!["Completed", "Cancelled", "Failed"].includes(transition.type)) {
    return state;
  }

  const approvalRequests = Object.fromEntries(
    Object.entries(state.rpc.state.approvalRequests).filter(
      ([, request]) =>
        !isPendingLockBitcoinApprovalEvent(request) ||
        request.request.content.swap_id !== swap_id,
    ),
  );
  return {
    ...state,
    rpc: { ...state.rpc, state: { ...state.rpc.state, approvalRequests } },
  };
}

export const store = configureStore({
  reducer: (
    state: CombinedState | undefined,
    action: Parameters<typeof combinedReducer>[1],
  ) => {
    if (walletUiStateReceived.match(action)) {
      const current = combinedReducer(state, action);
      const next = { ...current };
      for (const [key, slice] of Object.entries(action.payload)) {
        const name = key as keyof CombinedState;
        if (!Object.hasOwn(current, name))
          throw new Error(`The extension sent unknown state ${key}`);
        (next as Record<string, unknown>)[name] = replaceStable(
          current[name] as unknown as Record<string, unknown>,
          slice as Record<string, unknown>,
        );
      }
      return next;
    }
    const next = combinedReducer(state, action);
    if (swapDriverTransitionReceived.match(action)) {
      return withoutOfferOfEndedDriver(next, action.payload);
    }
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
    getDefaultMiddleware({ serializableCheck: false }).concat(
      walletUiForwarding,
    ),
});

export const persistor =
  extensionRole === null || extensionRole === "owner"
    ? persistStore(store)
    : null;

export async function saveSettings(): Promise<void> {
  if (persistor === null)
    throw new Error("Only the extension's background page saves settings");
  await persistor.flush();
  await Promise.all([...latestWrites.keys()].map(saveCurrent));
}

async function saveCurrent(key: string): Promise<void> {
  const write = latestWrites.get(key)!;
  try {
    await write.done;
  } catch {
    if (latestWrites.get(key) !== write) return saveCurrent(key);
    await trackedStorage.setItem(key, write.value);
  }
}

export const storeHydrated = new Promise<void>((resolve) => {
  if (persistor === null) {
    resolve();
    return;
  }
  const check = () => {
    if (!persistor.getState().bootstrapped) return false;
    resolve();
    return true;
  };
  if (check()) return;
  const unsubscribe = persistor.subscribe(() => {
    if (check()) unsubscribe();
  });
});

registerAppStore(store);

export type BrowserRootState = ReturnType<typeof store.getState>;

export const useBrowserSelector: TypedUseSelectorHook<BrowserRootState> =
  useSelector;
