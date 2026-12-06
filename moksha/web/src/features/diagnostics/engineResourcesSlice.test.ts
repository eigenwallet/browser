// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { engineEvent } from "@/protocol/engineEvent";
import { walletUiStateReceived } from "@/protocol/walletUiProtocol";
import { store } from "@/state/store";
import { walletReady } from "@/state/walletSlice";
import { engineResourcesSlice, MEMORY_SAMPLES } from "./engineResourcesSlice";

const reduce = engineResourcesSlice.reducer;

describe("engineResourcesSlice", () => {
  it("keeps each memory sample with the time the page received it", () => {
    const sample = engineEvent({
      channelName: "MemoryUsage",
      event: { bytes: 1024 },
    });
    const state = reduce(undefined, sample);

    expect(state.memory).toEqual([
      { at: sample.meta.receivedAtMs, bytes: 1024 },
    ]);
  });

  it("keeps only the newest memory samples", () => {
    let state = reduce(undefined, { type: "init" });
    for (let bytes = 0; bytes < MEMORY_SAMPLES + 5; bytes++) {
      state = reduce(
        state,
        engineEvent({ channelName: "MemoryUsage", event: { bytes } }),
      );
    }

    expect(state.memory).toHaveLength(MEMORY_SAMPLES);
    expect(state.memory[0].bytes).toBe(5);
    expect(state.memory.at(-1)?.bytes).toBe(MEMORY_SAMPLES + 4);
  });

  it("ignores events of other channels", () => {
    const initial = reduce(undefined, { type: "init" });
    const state = reduce(
      initial,
      engineEvent({
        channelName: "SyncSummary",
        event: { type: "NotConfigured" },
      }),
    );

    expect(state).toBe(initial);
  });

  it("keeps the engine's memory when another wallet opens", () => {
    const state = reduce(
      reduce(
        undefined,
        engineEvent({ channelName: "MemoryUsage", event: { bytes: 1 } }),
      ),
      walletReady({
        fingerprint: "new-wallet",
        address: "new-address",
        network: "testnet",
        peer_id: "new-peer",
      }),
    );

    expect(state.memory).toHaveLength(1);
  });
});

it("updates the store's engine resources from an engine event", () => {
  store.dispatch(
    engineEvent({ channelName: "MemoryUsage", event: { bytes: 4096 } }),
  );

  expect(store.getState().engineResources.memory.at(-1)?.bytes).toBe(4096);
});

it("gives a wallet tab the background page's engine resources", () => {
  const owner = reduce(
    undefined,
    engineEvent({ channelName: "MemoryUsage", event: { bytes: 2048 } }),
  );

  store.dispatch(
    walletUiStateReceived({
      engineResources: JSON.parse(JSON.stringify(owner)),
    }),
  );

  expect(store.getState().engineResources).toEqual(owner);
});
