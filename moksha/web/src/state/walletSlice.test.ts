// @vitest-environment jsdom
import { configureStore } from "@reduxjs/toolkit";
import {
  WalletOperationKind,
  type WalletSetupRequest,
} from "gui-shared/models";
import { persistReducer, persistStore } from "redux-persist";
import { describe, expect, it } from "vitest";
import { engineEvent } from "@/protocol/engineEvent";
import { activeWalletMissing } from "./browserSettingsSlice";
import { engineDeathReceived } from "./engineSlice";
import { extensionSnapshot } from "./extensionProtocol";
import { store } from "./store";
import {
  PERSISTED_WALLET_FIELDS,
  walletReady,
  walletSetupFailed,
  walletSlice,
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
    expect(state.walletSetupInProgress).toBe(true);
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

    expect(state.walletSetupInProgress).toBe(false);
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

    expect(state.walletSetupInProgress).toBe(false);
    expect(state.activeWalletOperation).toBeNull();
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

    state = { ...state, walletSetupInProgress: true };
    state = reduce(state, engineDeathReceived({ reason: "crashed" }));
    expect(state.walletSetupInProgress).toBe(false);
    expect(state.activeWalletOperation).toBeNull();
  });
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
    expect(PERSISTED_WALLET_FIELDS).toEqual(["lastKnownBalance"]);
  });
});

it("gives a website the wallet without its setup, its seed or its saved balance", () => {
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
  const snapshot = extensionSnapshot(store.getState());
  expect(Object.keys(snapshot.wallet).sort()).toEqual([
    "activeWalletOperation",
    "bitcoin",
    "wallet",
    "walletOperations",
  ]);
  expect(snapshot.wallet.wallet).toEqual(wallet);
  expect(JSON.stringify(snapshot)).not.toContain("secret setup failure");
});
