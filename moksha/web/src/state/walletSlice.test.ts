// @vitest-environment jsdom
import { configureStore } from "@reduxjs/toolkit";
import {
  WalletOperationKind,
  WalletSetupRoute,
  type WalletSetupRequest,
} from "gui-shared/models";
import { persistReducer, persistStore } from "redux-persist";
import { describe, expect, it } from "vitest";
import { engineEvent } from "@/protocol/engineEvent";
import { activeWalletMissing } from "./browserSettingsSlice";
import { engineDeathReceived } from "./engineSlice";
import { widgetSnapshot } from "./widgetSnapshot";
import { store } from "./store";
import {
  PERSISTED_WALLET_FIELDS,
  walletReady,
  walletSetupFailed,
  walletStoreLost,
  walletSlice,
  type WalletState,
} from "./walletSlice";

const reduce = walletSlice.reducer;

const wallet = {
  fingerprint: "wallet-id",
  address: "wallet-address",
  network: "testnet",
  peer_id: "wallet-peer",
};

const status = {
  confirmed_sats: 10,
  pending_sats: 2,
  max_giveable_sats: 8,
  max_giveable_fee_sats: 2,
  chain_height: 42,
  address: "wallet-address",
};

describe("walletSlice", () => {
  it("invalidates wallet-scoped facts when Rust announces a new wallet", () => {
    let state = reduce(
      undefined,
      engineEvent({
        channelName: "BitcoinWalletStatus",
        event: {
          confirmed_sats: 10,
          pending_sats: 2,
          max_giveable_sats: 8,
          max_giveable_fee_sats: 2,
          chain_height: 42,
          address: "old-address",
        },
      }),
    );
    state = reduce(
      state,
      walletReady({
        fingerprint: "new-wallet",
        address: "new-address",
        network: "testnet",
        peer_id: "new-peer",
      }),
    );

    expect(state.wallet?.address).toBe("new-address");
    expect(state.bitcoin).toBeNull();
  });

  it("shows why the wallet selected for startup cannot open", () => {
    const state = reduce(
      undefined,
      activeWalletMissing("The wallet is no longer stored"),
    );
    expect(state.walletSetupError).toBe("The wallet is no longer stored");
  });

  it("opens the local wallet while its initial chain sync continues", () => {
    const request = {
      request_id: "setup-request",
      answered: false,
      step: {
        type: "BackupSeed",
        content: { first_wallet_setup: true },
      },
    } satisfies WalletSetupRequest;
    let state = reduce(
      undefined,
      engineEvent({ channelName: "WalletSetup", event: request }),
    );

    state = reduce(
      state,
      engineEvent({
        channelName: "WalletSetup",
        event: { ...request, answered: true },
      }),
    );

    expect(state.walletSetup).toBeNull();
    expect(state.walletSetupWait).toBe("opening");
    state = reduce(
      state,
      engineEvent({
        channelName: "WalletOperationStarted",
        event: { operation: WalletOperationKind.Setup },
      }),
    );

    state = reduce(
      state,
      walletReady({
        fingerprint: "disposable-wallet",
        address: "wallet-address",
        network: "testnet",
        peer_id: "wallet-peer",
      }),
    );

    expect(state.walletSetupWait).toBeNull();
    expect(state.activeWalletOperation).toBe(WalletOperationKind.Setup);

    state = reduce(
      state,
      engineEvent({
        channelName: "WalletOperationFinished",
        event: {
          operation: WalletOperationKind.Setup,
          outcome: { type: "Completed" },
        },
      }),
    );

    expect(state.walletSetupWait).toBeNull();
    expect(state.activeWalletOperation).toBeNull();
  });

  it("replaces a failed setup with a wait until the retry asks or fails", () => {
    const operation = WalletOperationKind.Setup;
    const start = engineEvent({
      channelName: "WalletOperationStarted",
      event: { operation },
    });
    const retry = reduce(reduce(undefined, walletSetupFailed("First")), start);
    expect(retry.walletSetupError).toBeNull();
    expect(retry.walletSetupWait).toBe("preparing");
    expect(
      walletSlice.selectors.selectWalletSetupShown({ wallet: retry }),
    ).toBe(true);

    const stopped = reduce(retry, engineDeathReceived({ reason: "crashed" }));
    expect(stopped.walletSetupWait).toBeNull();
    expect(stopped.activeWalletOperation).toBeNull();

    const failed = reduce(
      retry,
      engineEvent({
        channelName: "WalletOperationFinished",
        event: {
          operation,
          outcome: { type: "Failed", content: { error: "Second" } },
        },
      }),
    );
    expect(failed.walletSetupWait).toBeNull();
    expect(failed.walletSetupError).toBe("Second");
    const request = {
      request_id: "retry",
      answered: false,
      step: { type: "ChooseSeed", content: { wallets: [] } },
    } satisfies WalletSetupRequest;
    const asked = reduce(
      reduce(failed, start),
      engineEvent({ channelName: "WalletSetup", event: request }),
    );
    expect(asked.walletSetupWait).toBeNull();
    expect(asked.walletSetup).toEqual(request);
    expect(asked.walletSetupError).toBeNull();
  });

  it("treats a post-open setup failure as a retryable synchronization failure", () => {
    let state = reduce(
      reduce(undefined, walletReady(wallet)),
      engineEvent({
        channelName: "WalletOperationFinished",
        event: {
          operation: WalletOperationKind.Setup,
          outcome: { type: "Failed", content: { error: "Chain scan failed" } },
        },
      }),
    );
    expect(state.walletSetupError).toBeNull();
    expect(state.walletOperations[WalletOperationKind.Setup]).toEqual({
      type: "Failed",
      content: { error: "Chain scan failed" },
    });

    state = reduce(
      state,
      engineEvent({
        channelName: "WalletOperationStarted",
        event: { operation: WalletOperationKind.Sync },
      }),
    );
    expect(state.activeWalletOperation).toBe(WalletOperationKind.Sync);
    expect(state.walletOperations[WalletOperationKind.Setup]).toBeUndefined();

    state = reduce(
      state,
      engineEvent({
        channelName: "WalletOperationFinished",
        event: {
          operation: WalletOperationKind.Sync,
          outcome: { type: "Completed" },
        },
      }),
    );
    expect(state.walletSetupError).toBeNull();
    expect(state.activeWalletOperation).toBeNull();
  });

  it("keeps the balance of the open wallet, keyed by its address", () => {
    let state = reduce(
      undefined,
      engineEvent({ channelName: "BitcoinWalletStatus", event: status }),
    );
    expect(state.bitcoin).toEqual(status);
    expect(state.lastKnownBalance).toBeNull();

    state = reduce(state, walletReady(wallet));
    state = reduce(
      state,
      engineEvent({ channelName: "BitcoinWalletStatus", event: status }),
    );
    expect(state.lastKnownBalance).toEqual({
      address: "wallet-address",
      sats: 12,
    });
  });

  it("stops the setup and the operation when the engine dies", () => {
    let state = reduce(
      undefined,
      engineEvent({
        channelName: "WalletOperationStarted",
        event: { operation: WalletOperationKind.Sync },
      }),
    );
    state = reduce(state, walletSetupFailed("The storage refused the wallet"));
    expect(state.walletSetupError).toBe("The storage refused the wallet");

    state = { ...state, walletSetupWait: "opening" };
    state = reduce(state, engineDeathReceived({ reason: "crashed" }));
    expect(state.walletSetupWait).toBeNull();
    expect(state.activeWalletOperation).toBeNull();
  });
});

describe("wallet tabs", () => {
  const tabs = (state: WalletState) =>
    walletSlice.selectors.selectWalletScreensEnabled({ wallet: state });
  const setup = {
    request_id: "setup-request",
    answered: false,
    step: { type: "BackupSeed", content: { first_wallet_setup: true } },
  } satisfies WalletSetupRequest;

  it("open with a wallet and no setup, also after the engine died", () => {
    const open = reduce(undefined, walletReady(wallet));
    expect(tabs(reduce(undefined, { type: "none" }))).toBe(false);
    expect(tabs(open)).toBe(true);
    expect(tabs({ ...open, walletSetup: setup })).toBe(false);
    expect(tabs({ ...open, walletSetupWait: "opening" })).toBe(false);
    expect(
      tabs(reduce(open, engineDeathReceived({ reason: "crashed" }))),
    ).toBe(true);
  });

  it("give way to the setup while it has a step, a wait or a retry", () => {
    const shown = (state: WalletState) =>
      walletSlice.selectors.selectWalletSetupShown({ wallet: state });
    const none = reduce(undefined, { type: "none" });
    const open = reduce(undefined, walletReady(wallet));
    expect(shown(none)).toBe(false);
    expect(shown(open)).toBe(false);
    expect(shown({ ...none, walletSetup: setup })).toBe(true);
    expect(shown({ ...none, walletSetupWait: "opening" })).toBe(true);
    const failed = reduce(none, walletSetupFailed("The storage refused it"));
    expect(shown(failed)).toBe(true);
    expect(shown({ ...failed, wallet: open.wallet })).toBe(false);
  });

  it("reopens the wallet tabs when the engine dies during a setup question", () => {
    const open = reduce(undefined, walletReady(wallet));
    const asking = reduce(
      open,
      engineEvent({ channelName: "WalletSetup", event: setup }),
    );
    expect(tabs(asking)).toBe(false);
    const stopped = reduce(asking, engineDeathReceived({ reason: "crashed" }));
    expect(stopped.walletSetup).toBeNull();
    expect(tabs(stopped)).toBe(true);
  });

  it.each<WalletSetupRequest["step"]>([
    { type: "Introduction" },
    { type: "ChooseSeed", content: { wallets: [] } },
    {
      type: "SeedDetails",
      content: { route: WalletSetupRoute.New, wallets: [] },
    },
  ])(
    "keeps the setup wizard visible after $type until the next question",
    (step) => {
      const open = reduce(undefined, walletReady(wallet));
      const question = (answered: boolean) =>
        engineEvent({
          channelName: "WalletSetup",
          event: { request_id: "one", step, answered },
        });
      const waiting = reduce(reduce(open, question(false)), question(true));
      expect(waiting.walletSetup).toBeNull();
      expect(tabs(waiting)).toBe(false);
      expect(
        walletSlice.selectors.selectWalletSetupShown({ wallet: waiting }),
      ).toBe(true);
      const next = reduce(
        waiting,
        engineEvent({ channelName: "WalletSetup", event: setup }),
      );
      expect(next.walletSetupWait).toBeNull();
      expect(next.walletSetup).toEqual(setup);
    },
  );
});

describe("saved wallet state", () => {
  it("saves only the last known balance", async () => {
    const items = new Map<string, string>();
    const storage = {
      getItem: async (key: string) => items.get(key) ?? null,
      setItem: async (key: string, value: string) => {
        items.set(key, value);
      },
      removeItem: async (key: string) => {
        items.delete(key);
      },
    };
    const create = () => {
      const persisted = configureStore({
        reducer: persistReducer(
          { key: "wallet-test", storage, whitelist: [...PERSISTED_WALLET_FIELDS] },
          reduce,
        ),
        middleware: (getDefaultMiddleware) =>
          getDefaultMiddleware({ serializableCheck: false }),
      });
      const persistor = persistStore(persisted);
      const bootstrapped = new Promise<void>((resolve) => {
        const check = () => persistor.getState().bootstrapped && resolve();
        check();
        persistor.subscribe(check);
      });
      return { store: persisted, persistor, bootstrapped };
    };

    const first = create();
    await first.bootstrapped;
    first.store.dispatch(walletReady(wallet));
    first.store.dispatch(
      engineEvent({ channelName: "BitcoinWalletStatus", event: status }),
    );
    first.store.dispatch(walletStoreLost());
    await first.persistor.flush();

    const reloaded = create();
    await reloaded.bootstrapped;
    const state = reloaded.store.getState();
    expect(state.lastKnownBalance).toEqual({
      address: "wallet-address",
      sats: 12,
    });
    expect(state.wallet).toBeNull();
    expect(state.bitcoin).toBeNull();
    expect(state.storeLost).toBe(false);
    expect(PERSISTED_WALLET_FIELDS).toEqual(["lastKnownBalance"]);
  });
});

it("gives a widget a token of the wallet, without its setup, its seed or its saved balance", () => {
  store.dispatch(walletReady(wallet));
  store.dispatch(
    engineEvent({
      channelName: "WalletSetup",
      event: {
        request_id: "setup",
        answered: false,
        step: { type: "BackupSeed", content: { first_wallet_setup: true } },
      },
    }),
  );
  store.dispatch(walletSetupFailed("secret setup failure"));
  store.dispatch(walletStoreLost());
  const snapshot = widgetSnapshot(store.getState(), {
    makerPeer: "maker-peer",
    ownsSwap: () => true,
    walletToken: () => "token",
    bitcoinRevision: () => 1,
  });
  expect(Object.keys(snapshot.wallet).sort()).toEqual([
    "activeWalletOperation",
    "bitcoin",
    "wallet",
  ]);
  expect(snapshot.wallet.wallet).toBe("token");
  const text = JSON.stringify(snapshot);
  for (const secret of [
    "secret setup failure",
    wallet.fingerprint,
    wallet.address,
    wallet.peer_id,
  ])
    expect(text).not.toContain(secret);
});
