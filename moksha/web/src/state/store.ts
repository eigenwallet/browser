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
import {
  FLUSH,
  PAUSE,
  PERSIST,
  PURGE,
  REGISTER,
  REHYDRATE,
  persistReducer,
  persistStore,
  type Persistor,
} from "redux-persist";
import {
  swapCardsSlice,
  PERSISTED_SWAP_CARDS_FIELDS,
  selectSwapCardIds,
  swapSetupHidden,
} from "./swapCardsSlice";
import {
  selectPreRunStartFlow,
  swapDriverPhasesLost,
  swapsSlice,
} from "./swapsSlice";
import { swapCardHidesSetup } from "@/features/swap-setup/swapSetupVisibility";
import {
  browserSettingsSlice,
  PERSISTED_SETTINGS_FIELDS,
} from "./browserSettingsSlice";
import engineQueriesReducer from "./engineQueriesSlice";
import { extensionSnapshotReceived } from "./extensionProtocol";
import { engineResourcesSlice } from "@/features/diagnostics/engineResourcesSlice";
import { walletSyncSlice } from "./walletSyncSlice";
import { PERSISTED_WALLET_FIELDS, walletSlice } from "./walletSlice";
import { historySlice } from "./historySlice";
import { makerSlice } from "./makerSlice";
import { captchaSlice } from "./captchaSlice";
import { bitcoinLockSlice } from "./bitcoinLockSlice";
import { engineSlice } from "./engineSlice";
import { websitesSlice } from "./websitesSlice";
import { onEngine } from "@/protocol/engineEvent";
import { WALLET_UI_LOCAL, walletUiStateReceived } from "@/protocol/walletUiProtocol";
import { listenerMiddleware } from "./listeners";
import { withCardsOfSwaps } from "./swapCardRules";

export const PERSISTED_KEYS = [
  "persist:moksha-settings-v1",
  "persist:moksha-wallet-v1",
  "persist:moksha-shared-settings",
  "persist:moksha-swap-cards-v1",
];

export interface SettingsStorage {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
  removeItem(key: string): void | Promise<void>;
}

let settingsStorage: SettingsStorage | null = null;

function storageOfSettings(): SettingsStorage {
  if (settingsStorage === null)
    throw new Error("Only the extension's background page saves settings");
  return settingsStorage;
}

type SettingsWrite = { value: string; done: Promise<void> };
const latestWrites = new Map<string, SettingsWrite>();
const trackedStorage = {
  getItem: (key: string) => storageOfSettings().getItem(key),
  setItem: (key: string, value: string) => {
    const done = Promise.resolve(storageOfSettings().setItem(key, value));
    latestWrites.set(key, { value, done });
    return done;
  },
  removeItem: (key: string) => storageOfSettings().removeItem(key),
};

const persistedBrowserSettingsReducer = persistReducer(
  {
    key: "moksha-settings-v1",
    storage: trackedStorage,
    whitelist: [...PERSISTED_SETTINGS_FIELDS],
  },
  browserSettingsSlice.reducer,
);

const persistedWalletReducer = persistReducer(
  {
    key: "moksha-wallet-v1",
    storage: trackedStorage,
    whitelist: [...PERSISTED_WALLET_FIELDS],
  },
  walletSlice.reducer,
);

const persistedSettingsReducer = persistReducer(
  {
    key: "moksha-shared-settings",
    storage: trackedStorage,
    whitelist: ["theme"],
  },
  settingsReducer,
);

const persistedSwapCardsReducer = persistReducer(
  {
    key: "moksha-swap-cards-v1",
    storage: trackedStorage,
    whitelist: [...PERSISTED_SWAP_CARDS_FIELDS],
  },
  swapCardsSlice.reducer,
);

const combinedReducer = combineReducers({
  rpc: rpcReducer,
  p2p: p2pReducer,
  rates: ratesReducer,
  settings: persistedSettingsReducer,
  engine: engineSlice.reducer,
  maker: makerSlice.reducer,
  captcha: captchaSlice.reducer,
  bitcoinLock: bitcoinLockSlice.reducer,
  browserSettings: persistedBrowserSettingsReducer,
  wallet: persistedWalletReducer,
  history: historySlice.reducer,
  swaps: swapsSlice.reducer,
  swapCards: persistedSwapCardsReducer,
  engineResources: engineResourcesSlice.reducer,
  walletSync: walletSyncSlice.reducer,
  engineQueries: engineQueriesReducer,
  websites: websitesSlice.reducer,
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

interface WalletUiConnection {
  forward(action: UnknownAction): void;
  connectionLost(): boolean;
}

type Forwarding =
  | { type: "local" }
  | { type: "notConnected" }
  | { type: "connected"; connection: WalletUiConnection };

let forwarding: Forwarding = { type: "local" };

export function expectWalletUiForwarding() {
  if (forwarding.type !== "local")
    throw new Error("This wallet tab already forwards its actions");
  forwarding = { type: "notConnected" };
}

export function setWalletUiForwarding(connection: WalletUiConnection) {
  forwarding = { type: "connected", connection };
}

const walletUiForwarding: Middleware = () => (next) => (action) => {
  if (
    forwarding.type !== "local" &&
    isPlainAction(action) &&
    !walletUiStateReceived.match(action) &&
    (action.meta as Record<string, unknown> | undefined)?.[WALLET_UI_LOCAL] !==
      true
  ) {
    if (forwarding.type === "notConnected")
      throw new Error("This wallet tab is not connected to the extension");
    const { connection } = forwarding;
    if (!connection.connectionLost()) connection.forward(action);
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

function withoutPhasesOfFailedDriverQuery(
  previous: CombinedState | undefined,
  next: CombinedState,
): CombinedState {
  if (
    previous?.engineQueries.swapDrivers.type !== "pending" ||
    next.engineQueries.swapDrivers.type !== "failed"
  ) {
    return next;
  }

  return {
    ...next,
    swaps: swapsSlice.reducer(next.swaps, swapDriverPhasesLost()),
  };
}

function withSetupViewOfCards(next: CombinedState): CombinedState {
  const { seenSwapCardIds } = next.swapCards.swapSetupView;
  const seen = new Set(seenSwapCardIds);
  const cardIds = selectSwapCardIds(next);
  const startedHere = new Set(
    Object.values(next.swaps.startFlows).map((flow) => flow.swap_id),
  );
  const offerStep = selectPreRunStartFlow(next)?.request.step.type;
  const hides = cardIds.some(
    (swapId) =>
      !seen.has(swapId) &&
      swapCardHidesSetup({
        startedHere: startedHere.has(swapId),
        driverRunning: next.swaps.drivers[swapId]?.phase != null,
        choosingOffer: offerStep === "Starting" || offerStep === "Approve",
        holdingStart: next.swapCards.websiteStart.held,
      }),
  );
  if (!hides) return next;
  return {
    ...next,
    swapCards: persistedSwapCardsReducer(
      next.swapCards,
      swapSetupHidden(cardIds),
    ),
  };
}

function reduce(
  state: CombinedState | undefined,
  action: Parameters<typeof combinedReducer>[1],
): CombinedState {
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
  const next = withCardsOfSwaps(
    state,
    withoutPhasesOfFailedDriverQuery(state, combinedReducer(state, action)),
    action,
    persistedSwapCardsReducer,
  );
  if (onEngine("SwapDriverTransition")(action)) {
    return withoutOfferOfEndedDriver(next, action.payload.event);
  }
  if (!extensionSnapshotReceived.match(action)) return next;
  return {
    ...next,
    engine: mergeSnapshot(next.engine, {
      lifecycle: action.payload.engine.lifecycle,
    }),
    maker: mergeSnapshot(next.maker, action.payload.maker),
    captcha: mergeSnapshot(next.captcha, action.payload.captcha),
    wallet: mergeSnapshot(next.wallet, action.payload.wallet),
    history: mergeSnapshot(next.history, {
      ...action.payload.history,
      pastSwapsNextOffset:
        action.payload.history.pastSwapsNextOffset === null
          ? undefined
          : action.payload.history.pastSwapsNextOffset,
    }),
    swaps: mergeSnapshot(next.swaps, action.payload.swaps),
    engineResources: mergeSnapshot(
      next.engineResources,
      action.payload.engineResources,
    ),
    walletSync: mergeSnapshot(next.walletSync, action.payload.walletSync),
    engineQueries: mergeSnapshot(
      next.engineQueries,
      action.payload.engineQueries,
    ),
    rpc: {
      ...next.rpc,
      state: {
        ...next.rpc.state,
        approvalRequests: action.payload.approvals,
      },
    },
  };
}

export const store = configureStore({
  reducer: (
    state: CombinedState | undefined,
    action: Parameters<typeof combinedReducer>[1],
  ) => {
    const next = reduce(state, action);
    return walletUiStateReceived.match(action)
      ? next
      : withSetupViewOfCards(next);
  },
  middleware: (getDefaultMiddleware) =>
    getDefaultMiddleware({
      serializableCheck: {
        ignoredActions: [FLUSH, REHYDRATE, PAUSE, PERSIST, PURGE, REGISTER],
      },
    })
      .prepend(listenerMiddleware.middleware)
      .concat(walletUiForwarding),
});

export let persistor: Persistor | null = null;

export function persistSettings(storage: SettingsStorage): Promise<void> {
  if (persistor !== null) throw new Error("The settings are already persisted");
  settingsStorage = storage;
  const started = persistStore(store);
  persistor = started;
  return new Promise((resolve) => {
    const check = () => {
      if (!started.getState().bootstrapped) return false;
      resolve();
      return true;
    };
    if (check()) return;
    const unsubscribe = started.subscribe(() => {
      if (check()) unsubscribe();
    });
  });
}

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

registerAppStore(store);

export type BrowserRootState = ReturnType<typeof store.getState>;

export type AppDispatch = typeof store.dispatch;

export const useBrowserSelector: TypedUseSelectorHook<BrowserRootState> =
  useSelector;
