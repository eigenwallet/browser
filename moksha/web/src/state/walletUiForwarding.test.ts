import type { UnknownAction } from "@reduxjs/toolkit";
import { beforeEach, expect, it, vi } from "vitest";

beforeEach(() => {
  vi.resetModules();
});

async function walletTabStore() {
  const module = await import("./store");
  const { selectEndpoints, setMoneroAddress } =
    await import("./browserSettingsSlice");
  module.expectWalletUiForwarding();
  const moneroAddress = () =>
    selectEndpoints(module.store.getState()).moneroAddress;
  return {
    ...module,
    moneroAddress,
    action: setMoneroAddress("typed-address"),
  };
}

it("throws an action of a wallet tab that is not connected yet", async () => {
  const { store, action, moneroAddress } = await walletTabStore();
  const before = moneroAddress();

  expect(() => store.dispatch(action)).toThrow(
    "This wallet tab is not connected to the extension",
  );
  expect(moneroAddress()).toBe(before);
});

it("keeps an action local after the connection of a wallet tab was lost", async () => {
  const { store, action, moneroAddress, setWalletUiForwarding } =
    await walletTabStore();
  const forward = vi.fn<(action: UnknownAction) => void>();
  setWalletUiForwarding({ forward, connectionLost: () => true });

  expect(() => store.dispatch(action)).not.toThrow();
  expect(forward).not.toHaveBeenCalled();
  expect(moneroAddress()).toBe("typed-address");
});
