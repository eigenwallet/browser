// @vitest-environment jsdom
import { ApolloSwapState, type SyncSummary } from "gui-shared/models";
import { describe, expect, it } from "vitest";
import { engineEvent } from "@/protocol/engineEvent";
import { walletUiStateReceived } from "@/protocol/walletUiProtocol";
import { walletReady } from "./walletSlice";
import { store } from "./store";
import { walletSyncSlice } from "./walletSyncSlice";

const reduce = walletSyncSlice.reducer;

const apollo = {
  swaps: [{ swap_id: "swap", state: ApolloSwapState.Published }],
};
const sync: SyncSummary = { type: "NotConfigured" };

const newWallet = walletReady({
  fingerprint: "new-wallet",
  address: "new-address",
  network: "testnet",
  peer_id: "new-peer",
});

describe("walletSyncSlice", () => {
  it("takes the backups and the sync from their channels", () => {
    let state = reduce(undefined, { type: "init" });
    state = reduce(
      state,
      engineEvent({ channelName: "ApolloStatus", event: apollo }),
    );
    state = reduce(
      state,
      engineEvent({ channelName: "SyncSummary", event: sync }),
    );

    expect(state.apolloStatus).toEqual(apollo);
    expect(state.syncSummary).toEqual(sync);
  });

  it("ignores events of other channels", () => {
    const initial = reduce(undefined, { type: "init" });
    const state = reduce(
      initial,
      engineEvent({ channelName: "MemoryUsage", event: { bytes: 1 } }),
    );

    expect(state).toBe(initial);
  });

  it("forgets the sync and the backups of the previous wallet", () => {
    let state = reduce(
      undefined,
      engineEvent({ channelName: "ApolloStatus", event: apollo }),
    );
    state = reduce(
      state,
      engineEvent({ channelName: "SyncSummary", event: sync }),
    );
    state = reduce(state, newWallet);

    expect(state.syncSummary).toBeNull();
    expect(state.apolloStatus).toBeNull();
  });
});

it("updates the store's wallet sync from an engine event", () => {
  store.dispatch(engineEvent({ channelName: "ApolloStatus", event: apollo }));

  expect(store.getState().walletSync.apolloStatus).toEqual(apollo);
});

it("gives a wallet tab the background page's wallet sync", () => {
  const owner = reduce(
    undefined,
    engineEvent({ channelName: "SyncSummary", event: sync }),
  );

  store.dispatch(
    walletUiStateReceived({
      walletSync: JSON.parse(JSON.stringify(owner)),
    }),
  );

  expect(store.getState().walletSync).toEqual(owner);
});
