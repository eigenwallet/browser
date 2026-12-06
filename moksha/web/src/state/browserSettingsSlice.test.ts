// @vitest-environment jsdom
import { BitcoinNetwork } from "gui-shared/models";
import { configureStore } from "@reduxjs/toolkit";
import { persistReducer, persistStore } from "redux-persist";
import { describe, expect, it } from "vitest";
import type { UnknownAction } from "@reduxjs/toolkit";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";
import {
  activeWalletCleared,
  activeWalletMissing,
  browserSettingsSlice,
  PERSISTED_SETTINGS_FIELDS,
  type ResettableSetting,
  selectSettingIsDefault,
  selectSettingsAwaitingRestart,
  setBitcoinRefundAddress,
  setDarkTheme,
  setEsploraUrl,
  setLightTheme,
  setMoneroAddress,
  setMoneroLockConfirmations,
  setMoneroNode,
  setOnChainBackup,
  setSyncServers,
  setThemeFollowsSystem,
  settingReset,
  swapTutorialFinished,
  swapTutorialPostponed,
  walletSetupSent,
} from "./browserSettingsSlice";
import { setupWalletCommand, walletReady } from "./walletSlice";
import { widgetSnapshot } from "./widgetSnapshot";
import { store } from "./store";
import { engineDeathReceived } from "./engineSlice";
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

  const CHANGES: [ResettableSetting, UnknownAction][] = [
    ["esploraUrl", setEsploraUrl("https://custom.example/bitcoin")],
    ["moneroNode", setMoneroNode("https://custom.example/monero")],
    ["syncServers", setSyncServers("https://custom.example/sync")],
    ["moneroLockConfirmations", setMoneroLockConfirmations(10)],
    ["onChainBackup", setOnChainBackup(false)],
  ];
  const SETTINGS = CHANGES.map(([setting]) => setting);
  const isDefault = (
    slice: ReturnType<typeof reduce>,
    setting: ResettableSetting,
  ) => selectSettingIsDefault({ browserSettings: slice }, setting);

  it.each(SETTINGS)("resets %s alone to its default", (setting) => {
    const initial = reduce(undefined, { type: "initial" });
    const other =
      BUILD_NETWORK === BitcoinNetwork.Mainnet
        ? BitcoinNetwork.Testnet
        : BitcoinNetwork.Mainnet;
    let changed = CHANGES.reduce(
      (slice, [, change]) => reduce(slice, change),
      initial,
    );
    changed = reduce(changed, setMoneroAddress("keep-payout-address"));
    changed = {
      ...changed,
      syncServers: { ...changed.syncServers, [other]: "https://other.example" },
    };
    for (const each of SETTINGS) expect(isDefault(changed, each)).toBe(false);

    const reset = reduce(changed, settingReset(setting));

    for (const each of SETTINGS)
      expect(isDefault(reset, each)).toBe(each === setting);
    expect(reset.endpoints[BUILD_NETWORK].moneroAddress).toBe(
      "keep-payout-address",
    );
    expect(reset.syncServers[other]).toBe("https://other.example");
    expect(reset.endpoints[other]).toEqual(initial.endpoints[other]);
    expect(reduce(reset, settingReset(setting))).toEqual(reset);
  });

  it("calls a list with the default URLs the default, whatever its blank lines", () => {
    const initial = reduce(undefined, { type: "initial" });
    const spaced = reduce(
      initial,
      setEsploraUrl(`\n ${initial.endpoints[BUILD_NETWORK].esploraUrl}\n\n`),
    );
    expect(isDefault(spaced, "esploraUrl")).toBe(true);
  });

  describe("settings that wait for a restart", () => {
    const sent = (slice: ReturnType<typeof reduce>) =>
      reduce(
        slice,
        walletSetupSent(
          setupWalletCommand(
            slice.endpoints[BUILD_NETWORK].esploraUrl,
            slice.syncServers[BUILD_NETWORK],
            BUILD_NETWORK,
            slice.moneroLockConfirmations,
            slice.onChainBackup,
            null,
          ).args as Parameters<typeof walletSetupSent>[0],
        ),
      );
    const opened = (slice: ReturnType<typeof reduce>) =>
      reduce(
        slice,
        walletReady({
          fingerprint: "opened",
          address: "bcrt1qopened",
          network: "testnet",
          peer_id: "peer",
        }),
      );
    const setup = (slice: ReturnType<typeof reduce>) => opened(sent(slice));
    const awaiting = (slice: ReturnType<typeof reduce>) =>
      selectSettingsAwaitingRestart({ browserSettings: slice });

    it("lists none before the engine set up a wallet", () => {
      const changed = reduce(undefined, setMoneroLockConfirmations(10));
      expect(awaiting(changed)).toEqual([]);
    });

    it("lists a change after the setup, until the next setup", () => {
      const started = setup(reduce(undefined, { type: "initial" }));
      expect(awaiting(started)).toEqual([]);
      let changed = reduce(started, setOnChainBackup(false));
      changed = reduce(changed, setSyncServers("https://new.example/sync"));
      changed = reduce(changed, setMoneroLockConfirmations(10));
      changed = reduce(changed, setEsploraUrl("https://new.example/api"));
      changed = reduce(changed, setMoneroNode("https://xmr.example"));
      expect(awaiting(changed)).toEqual([
        "esploraUrl",
        "syncServers",
        "moneroLockConfirmations",
        "onChainBackup",
      ]);
      expect(awaiting(setup(changed))).toEqual([]);
    });

    it("lists nothing for a setup that did not open the wallet", () => {
      const failed = sent(reduce(undefined, { type: "initial" }));
      expect(awaiting(reduce(failed, setMoneroLockConfirmations(10)))).toEqual(
        [],
      );
      const open = setup(reduce(undefined, { type: "initial" }));
      const retried = sent(reduce(open, setMoneroLockConfirmations(10)));
      expect(awaiting(retried)).toEqual(["moneroLockConfirmations"]);
    });

    it("lists nothing once the engine stopped, because the next one sets up again", () => {
      const open = setup(reduce(undefined, { type: "initial" }));
      const changed = reduce(open, setSyncServers("https://new.example/sync"));
      const stopped = reduce(
        changed,
        engineDeathReceived({ reason: "RuntimeError: unreachable" }),
      );
      expect(awaiting(stopped)).toEqual([]);
      expect(awaiting(opened(stopped))).toEqual([]);
    });

    it("lists no change that was changed back", () => {
      const started = setup(reduce(undefined, setMoneroLockConfirmations(7)));
      const back = reduce(
        reduce(started, setMoneroLockConfirmations(3)),
        setMoneroLockConfirmations(7),
      );
      expect(awaiting(back)).toEqual([]);
      const resetToo = reduce(
        setup(reduce(undefined, { type: "initial" })),
        setOnChainBackup(false),
      );
      expect(
        awaiting(reduce(resetToo, settingReset("onChainBackup"))),
      ).toEqual([]);
    });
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
    state = reduce(state, settingReset("syncServers"));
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
    first.store.dispatch(setThemeFollowsSystem(true));
    first.store.dispatch(setLightTheme("mist"));
    first.store.dispatch(setDarkTheme("black"));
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
    expect(state.themeFollowsSystem).toBe(true);
    expect([state.lightTheme, state.darkTheme]).toEqual(["mist", "black"]);
    expect(state.swapTutorial).toEqual({ status: "finished" });
    expect(state.activeWallet).toBe("opened");
    expect(state.moneroNodeSuggestions).toEqual({
      [BitcoinNetwork.Mainnet]: [],
      [BitcoinNetwork.Testnet]: [],
    });
  });

  it("saves every field except the node suggestions and the engine's setup", () => {
    const fields = Object.keys(reduce(undefined, { type: "init" }));
    expect(
      fields.filter(
        (field) => !(PERSISTED_SETTINGS_FIELDS as readonly string[]).includes(field),
      ),
    ).toEqual(["moneroNodeSuggestions", "setupSent", "engineSetup"]);
  });
});

it("gives a widget none of the settings", () => {
  store.dispatch(setMoneroAddress("secret-monero-address"));
  store.dispatch(setBitcoinRefundAddress("secret-refund-address"));
  store.dispatch(setSyncServers("https://secret-sync.example"));
  const snapshot = widgetSnapshot(store.getState(), {
    makerPeer: "maker-peer",
    ownsSwap: () => true,
    walletToken: () => "token",
    bitcoinRevision: () => 1,
  });
  expect(snapshot).not.toHaveProperty("browserSettings");
  const text = JSON.stringify(snapshot);
  for (const secret of [
    "secret-monero-address",
    "secret-refund-address",
    "secret-sync.example",
  ])
    expect(text).not.toContain(secret);
});
