// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { walletUiStateReceived } from "@/protocol/walletUiProtocol";
import {
  engineDeathReceived,
  engineLoadChanged,
  engineSlice,
  engineCrashesChanged,
  recoveryModeStarted,
} from "./engineSlice";
import { PRIVATE_ENGINE_ERROR } from "./extensionProtocol";
import { widgetSnapshot, widgetSnapshotReceived } from "./widgetSnapshot";
import { store } from "./store";

const reduce = engineSlice.reducer;

describe("engineSlice", () => {
  it("keeps the first death, and whether the engine was ready", () => {
    let state = reduce(undefined, engineLoadChanged({ phase: "ready" }));
    state = reduce(state, engineDeathReceived({ reason: "first" }));
    state = reduce(state, engineDeathReceived({ reason: "second" }));
    state = reduce(state, engineLoadChanged({ phase: "starting" }));

    expect(state.lifecycle).toEqual({
      phase: "dead",
      death: { reason: "first" },
      wasReady: true,
    });
  });
});

it("gives a widget the phase, and the widget keeps whether it saw it ready", () => {
  const snapshot = widgetSnapshot(
    {
      ...store.getState(),
      engine: reduce(
        reduce(undefined, engineLoadChanged({ phase: "ready" })),
        engineDeathReceived({ reason: "/home/user/engine.wasm trapped" }),
      ),
    },
    {
      makerPeer: "peer",
      ownsSwap: () => true,
      walletToken: () => "token",
      bitcoinRevision: () => 1,
    },
  );
  expect(snapshot.engine).toEqual({ phase: "dead" });

  store.dispatch(
    widgetSnapshotReceived({ ...snapshot, engine: { phase: "ready" } }),
  );
  expect(store.getState().engine.lifecycle).toEqual({ phase: "ready" });
  store.dispatch(widgetSnapshotReceived(snapshot));
  expect(store.getState().engine.lifecycle).toEqual({
    phase: "dead",
    death: { reason: PRIVATE_ENGINE_ERROR },
    wasReady: true,
  });
});

const crash = {
  id: "crash",
  occurredAt: "2026-10-24T00:00:00Z",
  network: "testnet",
  wasmHash: null,
  expectedWasmHash: null,
  userAgent: "Firefox",
  detail: "panicked",
};

it("keeps the recovery mode and the crashes it is given", () => {
  let state = reduce(undefined, recoveryModeStarted());
  const crashes = {
    reports: [crash],
    historyError: null,
    saveError: "quota exceeded",
    unsavedReports: [crash],
  };
  state = reduce(state, engineCrashesChanged(crashes));
  expect(state).toMatchObject({
    recovery: true,
    crashes,
  });
});

it("gives a wallet tab the background page's engine state", () => {
  let owner = reduce(undefined, engineLoadChanged({ phase: "starting" }));
  owner = reduce(owner, recoveryModeStarted());
  owner = reduce(
    owner,
    engineCrashesChanged({
      reports: [crash],
      historyError: null,
      saveError: null,
      unsavedReports: [],
    }),
  );

  store.dispatch(
    walletUiStateReceived({ engine: JSON.parse(JSON.stringify(owner)) }),
  );

  expect(store.getState().engine).toEqual(owner);
});
