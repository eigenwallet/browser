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

it("waits for the owner before hiding a terminal card", async () => {
  const { store, setWalletUiForwarding } = await walletTabStore();
  const { walletUiStateReceived } = await import("@/protocol/walletUiProtocol");
  const { swapTerminalCardDismissed, selectSwapCardIds } =
    await import("./swapCardsSlice");
  const forward = vi.fn();
  setWalletUiForwarding({ forward, connectionLost: () => false });
  const swapId = "resumed";
  const terminalId = "first";
  const driver = {
    kind: "resume",
    phase: null,
    terminal: { type: "Cancelled" },
    terminalId,
  };
  const state = store.getState();
  store.dispatch(
    walletUiStateReceived({
      swaps: { ...state.swaps, drivers: { [swapId]: driver } },
    }),
  );
  const action = swapTerminalCardDismissed({ swapId, terminalId });
  store.dispatch(action);
  expect(forward).toHaveBeenCalledWith(action);
  expect(selectSwapCardIds(store.getState())).toContain(swapId);
  store.dispatch(
    walletUiStateReceived({
      swapCards: {
        ...state.swapCards,
        dismissedCards: { [swapId]: { type: "hidden" } },
      },
    }),
  );
  expect(selectSwapCardIds(store.getState())).not.toContain(swapId);
});
