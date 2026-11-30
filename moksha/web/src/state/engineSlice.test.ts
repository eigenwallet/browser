// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { walletUiStateReceived } from "@/protocol/walletUiProtocol";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";
import {
  engineDeathReceived,
  engineLoadChanged,
  engineSlice,
  engineCrashesChanged,
  extensionConnectionChanged,
  extensionReviewAnswered,
  extensionReviewSent,
  recoveryModeStarted,
} from "./engineSlice";
import {
  extensionSnapshot,
  extensionSnapshotReceived,
  PRIVATE_ENGINE_ERROR,
} from "./extensionProtocol";
import { store } from "./store";

const reduce = engineSlice.reducer;

describe("engineSlice", () => {
  it("counts the website's requests that wait in the extension", () => {
    let state = reduce(undefined, extensionReviewSent());
    state = reduce(state, extensionReviewSent());
    state = reduce(state, extensionReviewAnswered());
    expect(state.extensionReviews).toBe(1);
    state = reduce(state, extensionReviewAnswered());
    expect(state.extensionReviews).toBe(0);
  });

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

it("gives a website the network of the build and the phase without the reason", () => {
  const snapshot = extensionSnapshot({
    ...store.getState(),
    engine: reduce(
      reduce(undefined, engineLoadChanged({ phase: "ready" })),
      engineDeathReceived({ reason: "/home/user/engine.wasm trapped" }),
    ),
  });
  expect(snapshot.engine).toEqual({
    network: BUILD_NETWORK,
    lifecycle: {
      phase: "dead",
      death: { reason: PRIVATE_ENGINE_ERROR },
      wasReady: true,
    },
  });

  store.dispatch(extensionSnapshotReceived(snapshot));
  expect(store.getState().engine).not.toHaveProperty("network");
  expect(store.getState().engine.lifecycle).toEqual(snapshot.engine.lifecycle);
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

it("keeps the connection, the recovery mode and the crashes it is given", () => {
  let state = reduce(
    undefined,
    extensionConnectionChanged({ state: "error", detail: "closed" }),
  );
  state = reduce(state, recoveryModeStarted());
  const crashes = {
    reports: [crash],
    historyError: null,
    saveError: "quota exceeded",
    unsavedReports: [crash],
  };
  state = reduce(state, engineCrashesChanged(crashes));
  expect(state).toMatchObject({
    extensionConnection: { state: "error", detail: "closed" },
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
