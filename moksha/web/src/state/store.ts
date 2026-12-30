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
} from "gui-shared/store";
import {
  isPendingLockBitcoinApprovalEvent,
  SwapDriverKind,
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
  createTransform,
  persistReducer,
  persistStore,
  type Persistor,
} from "redux-persist";
import {
  swapCardsSlice,
  swapTerminalCardDismissed,
  PERSISTED_SWAP_CARDS_FIELDS,
} from "./swapCardsSlice";
import {
  type BrowserStartFlow,
  runsStartFlow,
  type SwapsState,
  swapDriverPhasesLost,
  swapsSlice,
} from "./swapsSlice";
import {
  browserSettingsSlice,
  PERSISTED_SETTINGS_FIELDS,
  sharedSettingsReducer,
} from "./browserSettingsSlice";
import engineQueriesReducer from "./engineQueriesSlice";
import {
  type WidgetSnapshot,
  widgetLifecycle,
  widgetSnapshotReceived,
} from "./widgetSnapshot";
import { widgetSlice } from "./widgetSlice";
import { engineResourcesSlice } from "@/features/diagnostics/engineResourcesSlice";
import { walletSyncSlice } from "./walletSyncSlice";
import { devAlertsSlice, PERSISTED_DEV_ALERTS_FIELDS } from "./devAlertsSlice";
import { PERSISTED_RELEASE_FIELDS, releaseSlice } from "./releaseSlice";
import {
  engineStopped,
  PERSISTED_WITHDRAW_FIELDS,
  withdrawSlice,
  type WithdrawState,
} from "./withdrawSlice";
import { PERSISTED_WALLET_FIELDS, walletSlice } from "./walletSlice";
import { historySlice, pastSwapsSlice } from "./historySlice";
import { makerSlice } from "./makerSlice";
import { type BrowserCaptchaChallenge, captchaSlice } from "./captchaSlice";
import { bitcoinLockSlice } from "./bitcoinLockSlice";
import { engineSlice } from "./engineSlice";
import { websitesSlice, type WebsiteSite } from "./websitesSlice";
import { onEngine } from "@/protocol/engineEvent";
import { WALLET_UI_LOCAL, walletUiStateReceived } from "@/protocol/walletUiProtocol";
import { listenerMiddleware } from "./listeners";
import { withCardsOfSwaps } from "./swapCardRules";

export const PERSISTED_KEYS = [
  "persist:moksha-settings-v1",
  "persist:moksha-wallet-v1",
  "persist:moksha-shared-settings",
  "persist:moksha-swap-cards-v1",
  "persist:moksha-dev-alerts-v1",
  "persist:moksha-release-v1",
  "persist:moksha-withdraw-v1",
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
  sharedSettingsReducer,
);

const persistedSwapCardsReducer = persistReducer(
  {
    key: "moksha-swap-cards-v1",
    storage: trackedStorage,
    whitelist: [...PERSISTED_SWAP_CARDS_FIELDS],
  },
  swapCardsSlice.reducer,
);

const persistedDevAlertsReducer = persistReducer(
  {
    key: "moksha-dev-alerts-v1",
    storage: trackedStorage,
    whitelist: [...PERSISTED_DEV_ALERTS_FIELDS],
  },
  devAlertsSlice.reducer,
);

const persistedReleaseReducer = persistReducer(
  {
    key: "moksha-release-v1",
    storage: trackedStorage,
    whitelist: [...PERSISTED_RELEASE_FIELDS],
  },
  releaseSlice.reducer,
);

const persistedWithdrawReducer = persistReducer(
  {
    key: "moksha-withdraw-v1",
    storage: trackedStorage,
    whitelist: [...PERSISTED_WITHDRAW_FIELDS],
    transforms: [
      createTransform<WithdrawState["shown"], WithdrawState["shown"]>(
        null,
        (shown) => shown && { ...shown, step: engineStopped(shown.step) },
        { whitelist: ["shown"] },
      ),
    ],
  },
  withdrawSlice.reducer,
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
  pastSwaps: pastSwapsSlice.reducer,
  swaps: swapsSlice.reducer,
  swapCards: persistedSwapCardsReducer,
  engineResources: engineResourcesSlice.reducer,
  walletSync: walletSyncSlice.reducer,
  devAlerts: persistedDevAlertsReducer,
  release: persistedReleaseReducer,
  withdraw: persistedWithdrawReducer,
  engineQueries: engineQueriesReducer,
  websites: websitesSlice.reducer,
  widget: widgetSlice.reducer,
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
    if (!connection.connectionLost()) {
      connection.forward(action);
      if (swapTerminalCardDismissed.match(action)) return action;
    }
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
  if (
    !["Completed", "Cancelled", "StoppedBeforeLock", "Failed"].includes(
      transition.type,
    )
  ) {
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

function withSiteOfSetup(state: CombinedState): CombinedState {
  const site = siteOfSetup(state);
  const known = state.websites.setupSite;
  if (
    site?.origin === known?.origin &&
    site?.privateWindow === known?.privateWindow
  )
    return state;
  return { ...state, websites: { ...state.websites, setupSite: site } };
}

function siteOfSetup({
  websites,
  swaps,
  engine,
}: CombinedState): WebsiteSite | null {
  if (engine.lifecycle.phase === "dead") return null;
  const setupRuns =
    Object.values(swaps.startFlows).some(
      ({ request }) => request.step.type !== "Run",
    ) ||
    Object.entries(swaps.drivers).some(
      ([swapId, driver]) =>
        driver.kind === SwapDriverKind.Start &&
        driver.phase !== null &&
        !runsStartFlow(swaps, swapId),
    );
  if (setupRuns) return websites.setupSite;
  if (websites.start === null) return null;
  const { origin, privateWindow } = websites.start;
  return { origin, privateWindow };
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

function withWidgetSnapshot(
  state: CombinedState,
  { engine, captcha, maker, wallet, engineQueries, swaps }: WidgetSnapshot,
): CombinedState {
  return {
    ...state,
    engine: {
      ...state.engine,
      lifecycle: widgetLifecycle(state.engine.lifecycle, engine.phase),
    },
    captcha: mergeSnapshot(state.captcha, {
      ...captcha,
      captchaChallenges: captcha.captchaChallenges as BrowserCaptchaChallenge[],
    }),
    maker: mergeSnapshot(state.maker, maker),
    wallet: mergeSnapshot(state.wallet, {
      activeWalletOperation: wallet.activeWalletOperation,
    }),
    widget: mergeSnapshot(state.widget, {
      wallet: wallet.wallet,
      bitcoin: wallet.bitcoin,
    }),
    engineQueries: mergeSnapshot(state.engineQueries, engineQueries),
    swaps: mergeSnapshot(state.swaps, {
      drivers: swaps.drivers,
      startFlows: swaps.startFlows as Record<string, BrowserStartFlow>,
      progress: swaps.progress as SwapsState["progress"],
    }),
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
  const next = withSiteOfSetup(
    withCardsOfSwaps(
      state,
      withoutPhasesOfFailedDriverQuery(state, combinedReducer(state, action)),
      action,
      persistedSwapCardsReducer,
    ),
  );
  if (onEngine("SwapDriverTransition")(action)) {
    return withoutOfferOfEndedDriver(next, action.payload.event);
  }
  if (!widgetSnapshotReceived.match(action)) return next;
  return withWidgetSnapshot(next, action.payload);
}

export const store = configureStore({
  reducer: reduce,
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
  for (;;) {
    const writes = new Map(latestWrites);
    await Promise.all(
      Array.from(writes, ([key, write]) => saveCurrent(key, write)),
    );
    await persistor.flush();
    if (
      writes.size === latestWrites.size &&
      Array.from(writes).every(([key, write]) => latestWrites.get(key) === write)
    )
      return;
  }
}

async function saveCurrent(key: string, write: SettingsWrite): Promise<void> {
  try {
    await write.done;
  } catch {
    if (latestWrites.get(key) !== write) return;
    const done = trackedStorage.setItem(key, write.value);
    try {
      await done;
    } catch (error) {
      if (latestWrites.get(key)?.done === done) throw error;
    }
  }
}

registerAppStore(store);

export type BrowserRootState = ReturnType<typeof store.getState>;

export type AppDispatch = typeof store.dispatch;

export const useBrowserSelector: TypedUseSelectorHook<BrowserRootState> =
  useSelector;
