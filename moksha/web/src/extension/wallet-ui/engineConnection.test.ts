import type { UnknownAction } from "@reduxjs/toolkit";
import { expect, it, vi } from "vitest";

vi.mock("@/engine-client/extensionTransport", () => ({ usesExtension: false }));

const client = vi.hoisted(() => {
  const client = {
    failed: null as string | null,
    dispatch: null as ((action: UnknownAction) => void) | null,
    forward: vi.fn<(action: UnknownAction) => void>(() => {
      if (client.failed !== null) throw new Error(client.failed);
    }),
    call: vi.fn(async () => undefined),
    connectionLost: () => client.failed !== null,
  };
  return client;
});
vi.mock("./walletUiClient", () => ({
  connectWalletUi: ({
    dispatch,
  }: {
    dispatch: (action: UnknownAction) => void;
  }) => {
    client.dispatch = dispatch;
    return client;
  },
}));

it("forwards a refresh intent to the background page and sends no command itself", async () => {
  vi.stubGlobal("browser", { runtime: {}, storage: { session: {} } });
  const engine = await import("@/engine-client/engine");
  const { connectWalletTab } = await import("./engineConnection");
  engine.installEngineConnection(connectWalletTab());
  const { store } = await import("@/state/store");
  const { engineQueryWanted } = await import("@/state/listeners");

  engine.requestSyncSummary();

  expect(client.forward.mock.calls).toEqual([
    [engineQueryWanted("syncSummary")],
  ]);
  expect(client.call).not.toHaveBeenCalled();
  expect(store.getState().engineQueries.syncSummary).toEqual({ type: "idle" });
  vi.unstubAllGlobals();
});

it("does not forward or throw an intent after the connection to the background page failed", async () => {
  vi.stubGlobal("browser", { runtime: {}, storage: { session: {} } });
  const engine = await import("@/engine-client/engine");
  const { store } = await import("@/state/store");
  const { engineDeathReceived } = await import("@/state/engineSlice");
  const { WALLET_UI_LOCAL } = await import("@/protocol/walletUiProtocol");
  client.forward.mockClear();
  const reason =
    "The extension's background page stopped. Reload this tab to reconnect.";
  client.failed = reason;
  client.dispatch!({
    ...engineDeathReceived({ reason }),
    meta: { [WALLET_UI_LOCAL]: true },
  });

  expect(() => engine.requestApolloStatus()).not.toThrow();

  expect(client.forward).not.toHaveBeenCalled();
  expect(client.call).not.toHaveBeenCalled();
  expect(store.getState().engineQueries.apolloStatus).toEqual({
    type: "idle",
  });
  expect(store.getState().engine.lifecycle).toMatchObject({
    phase: "dead",
    death: { reason },
  });
  vi.unstubAllGlobals();
});
