// @vitest-environment jsdom
import { BitcoinNetwork } from "gui-shared/models";
import { configureStore } from "@reduxjs/toolkit";
import { persistReducer, persistStore } from "redux-persist";
import { describe, expect, it } from "vitest";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";
import {
  activeWalletCleared,
  activeWalletMissing,
  browserSettingsSlice,
  PERSISTED_SETTINGS_FIELDS,
  resetSettings,
  setBitcoinRefundAddress,
  setMoneroAddress,
  setOnChainBackup,
  setSyncServers,
  swapTutorialFinished,
  swapTutorialPostponed,
} from "./browserSettingsSlice";
import { setupWalletCommand, walletReady } from "./walletSlice";
import { extensionSnapshot } from "./extensionProtocol";
import { store } from "./store";
import { SWAP_TUTORIAL_POSTPONE_MS } from "./swapTutorial";

const reduce = browserSettingsSlice.reducer;

describe("browserSettingsSlice", () => {
  it("keeps sync servers scoped to the selected network", () => {
    const initial = reduce(undefined, { type: "initial" });
    const selected = BUILD_NETWORK;
    const other =
      selected === BitcoinNetwork.Mainnet
        ? BitcoinNetwork.Testnet
        : BitcoinNetwork.Mainnet;
    const otherServers = initial.syncServers[other];

    const state = reduce(
      initial,
      setSyncServers("https://one.example\nhttps://two.example"),
    );

    expect(state.syncServers[selected]).toBe(
      "https://one.example\nhttps://two.example",
    );
    expect(state.syncServers[other]).toBe(otherServers);
  });

  it("resets the selected network's settings without touching the addresses", () => {
    const initial = reduce(undefined, { type: "initial" });
    const network = BUILD_NETWORK;
    const other =
      network === BitcoinNetwork.Mainnet
        ? BitcoinNetwork.Testnet
        : BitcoinNetwork.Mainnet;
    const customized = {
      ...initial,
      moneroLockConfirmations: 10 as const,
      onChainBackup: false,
      endpoints: {
        ...initial.endpoints,
        [network]: {
          ...initial.endpoints[network],
          esploraUrl: "https://custom.example/bitcoin",
          moneroNode: "https://custom.example/monero",
          moneroAddress: "keep payout address",
          bitcoinRefundAddress: "keep refund address",
        },
        [other]: {
          ...initial.endpoints[other],
          maker: "other custom maker",
        },
      },
      syncServers: {
        ...initial.syncServers,
        [network]: "https://custom.example/sync",
        [other]: "https://other.example/sync",
      },
    };

    const reset = reduce(customized, resetSettings());

    expect(reset.endpoints[network]).toEqual({
      ...initial.endpoints[network],
      moneroAddress: "keep payout address",
      bitcoinRefundAddress: "keep refund address",
    });
    expect(reset.syncServers[network]).toBe(initial.syncServers[network]);
    expect(reset.endpoints[other]).toEqual(customized.endpoints[other]);
    expect(reset.syncServers[other]).toBe("https://other.example/sync");
    expect(reset.moneroLockConfirmations).toBe(initial.moneroLockConfirmations);
    expect(reset.onChainBackup).toBe(true);
    expect(reduce(reset, resetSettings())).toEqual(reset);
  });

  it("removes the white space of a pasted address", () => {
    const initial = reduce(undefined, { type: "initial" });
    const withMonero = reduce(
      initial,
      setMoneroAddress(" 53gEu GZUhP9\nJMEB\r\n "),
    );
    const withRefund = reduce(
      withMonero,
      setBitcoinRefundAddress("tb1q6rz28 mcfaxtmd6v\n"),
    );

    expect(withRefund.endpoints[BUILD_NETWORK].moneroAddress).toBe(
      "53gEuGZUhP9JMEB",
    );
    expect(withRefund.endpoints[BUILD_NETWORK].bitcoinRefundAddress).toBe(
      "tb1q6rz28mcfaxtmd6v",
    );
  });

  it.each([true, false])(
    "sends the on-chain backup setting %s with the wallet setup",
    (enabled) => {
      const state = reduce(
        reduce(undefined, setOnChainBackup(!enabled)),
        setOnChainBackup(enabled),
      );
      expect(state.onChainBackup).toBe(enabled);
      expect(
        setupWalletCommand(
          "https://esplora.test",
          "",
          BitcoinNetwork.Testnet,
          5,
          state.onChainBackup,
          null,
        ),
      ).toMatchObject({ args: { enable_apollo: enabled } });
    },
  );

  it("owes the tutorial until it is postponed or finished", () => {
    const initial = reduce(undefined, { type: "init" });
    expect(initial.swapTutorial).toEqual({ status: "pending" });
    const postponed = reduce(
      initial,
      swapTutorialPostponed({ nowMs: 5_000 }),
    );
    expect(postponed.swapTutorial).toEqual({
      status: "postponed",
      showAfterMs: 5_000 + SWAP_TUTORIAL_POSTPONE_MS,
    });
    expect(
      reduce(postponed, swapTutorialFinished()).swapTutorial,
    ).toEqual({ status: "finished" });
  });

  it("selects the wallet that opened, and forgets it only when told", () => {
    let state = reduce(
      undefined,
      walletReady({
        fingerprint: "opened",
        address: "address",
        network: "testnet",
        peer_id: "peer",
      }),
    );
    expect(state.activeWallet).toBe("opened");
    state = reduce(state, resetSettings());
    expect(state.activeWallet).toBe("opened");
    state = reduce(state, activeWalletCleared());
    expect(state.activeWallet).toBeNull();
    state = reduce(
      { ...state, activeWallet: "gone" },
      activeWalletMissing("The wallet is no longer stored"),
    );
    expect(state.activeWallet).toBeNull();
  });
});

describe("saved settings", () => {
  function memoryStorage() {
    const items = new Map<string, string>();
    return {
      getItem: async (key: string) => items.get(key) ?? null,
      setItem: async (key: string, value: string) => {
        items.set(key, value);
      },
      removeItem: async (key: string) => {
        items.delete(key);
      },
    };
  }

  function persistedStore(storage: ReturnType<typeof memoryStorage>) {
    const store = configureStore({
      reducer: persistReducer(
        {
          key: "settings-test",
          storage,
          whitelist: [...PERSISTED_SETTINGS_FIELDS],
        },
        reduce,
      ),
      middleware: (getDefaultMiddleware) =>
        getDefaultMiddleware({ serializableCheck: false }),
    });
    const persistor = persistStore(store);
    const bootstrapped = new Promise<void>((resolve) => {
      const check = () => persistor.getState().bootstrapped && resolve();
      check();
      persistor.subscribe(check);
    });
    return { store, persistor, bootstrapped };
  }

  it("keeps the person's choices across a reload, but not the node suggestions", async () => {
    const storage = memoryStorage();
    const first = persistedStore(storage);
    await first.bootstrapped;
    first.store.dispatch(setSyncServers("https://sync.example"));
    first.store.dispatch(setOnChainBackup(false));
    first.store.dispatch(swapTutorialFinished());
    first.store.dispatch(
      walletReady({
        fingerprint: "opened",
        address: "address",
        network: "testnet",
        peer_id: "peer",
      }),
    );
    first.store.dispatch(
      browserSettingsSlice.actions.moneroNodeSuggestionsLoaded({
        mainnet: ["https://main.example"],
        stagenet: ["https://stage.example"],
      }),
    );
    await first.persistor.flush();

    const reloaded = persistedStore(storage);
    await reloaded.bootstrapped;
    const state = reloaded.store.getState();
    expect(state.syncServers[BUILD_NETWORK]).toBe("https://sync.example");
    expect(state.onChainBackup).toBe(false);
    expect(state.swapTutorial).toEqual({ status: "finished" });
    expect(state.activeWallet).toBe("opened");
    expect(state.moneroNodeSuggestions).toEqual({
      [BitcoinNetwork.Mainnet]: [],
      [BitcoinNetwork.Testnet]: [],
    });
  });

  it("saves every field except the node suggestions", () => {
    const fields = Object.keys(reduce(undefined, { type: "init" }));
    expect(
      fields.filter(
        (field) => !(PERSISTED_SETTINGS_FIELDS as readonly string[]).includes(field),
      ),
    ).toEqual(["moneroNodeSuggestions"]);
  });
});

it("gives a website none of the settings", () => {
  store.dispatch(setMoneroAddress("secret-monero-address"));
  store.dispatch(setBitcoinRefundAddress("secret-refund-address"));
  store.dispatch(setSyncServers("https://secret-sync.example"));
  const snapshot = extensionSnapshot(store.getState());
  expect(snapshot).not.toHaveProperty("browserSettings");
  const text = JSON.stringify(snapshot);
  for (const secret of [
    "secret-monero-address",
    "secret-refund-address",
    "secret-sync.example",
  ])
    expect(text).not.toContain(secret);
});
