// @vitest-environment jsdom
import { SwapDriverKind, SwapDriverPhase } from "gui-shared/models";
import { afterEach, expect, it, vi } from "vitest";
import { engineEvent } from "@/protocol/engineEvent";
import { swapTerminalCardDismissed } from "./swapCardsSlice";


const SAVED: Record<string, Record<string, unknown>> = {
  "persist:moksha-settings-v1": { activeWallet: "saved-wallet" },
  "persist:moksha-wallet-v1": {
    lastKnownBalance: { address: "saved-address", sats: 1_234 },
  },
  "persist:moksha-shared-settings": { theme: "dark" },
  "persist:moksha-swap-cards-v1": {
    dismissedCards: { "saved-swap": { type: "hidden" } },
  },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function stubExtensionStorage(
  saved: Record<string, Record<string, unknown>>,
) {
  const values: Record<string, unknown> = Object.fromEntries(
    Object.entries(saved).map(([key, fields]) => [
      `moksha:settings:${key}`,
      JSON.stringify(
        Object.fromEntries(
          Object.entries({
            ...fields,
            _persist: { version: -1, rehydrated: true },
          }).map(([field, value]) => [field, JSON.stringify(value)]),
        ),
      ),
    ]),
  );
  vi.stubGlobal("browser", {
    storage: {
      local: {
        get: async (keys: string[]) =>
          Object.fromEntries(keys.map((key) => [key, values[key]])),
        set: async (items: Record<string, unknown>) => {
          Object.assign(values, items);
        },
        remove: async (key: string) => {
          delete values[key];
        },
      },
    },
  });
}

async function hydratedStore() {
  vi.resetModules();
  const module = await import("./store");
  const { loadExtensionSettingsStorage } = await import(
    "@/extension/platform/extensionSettingsStorage"
  );
  await module.persistSettings(
    await loadExtensionSettingsStorage(module.PERSISTED_KEYS),
  );
  return module;
}

it("restores each persisted key from extension storage", async () => {
  stubExtensionStorage(SAVED);
  const error = vi.spyOn(console, "error");

  const { store } = await hydratedStore();

  expect(error).not.toHaveBeenCalled();
  const state = store.getState();
  expect(state.browserSettings.activeWallet).toBe("saved-wallet");
  expect(state.wallet.lastKnownBalance).toEqual({
    address: "saved-address",
    sats: 1_234,
  });
  expect(state.settings.theme).toBe("dark");
  expect(state.swapCards.dismissedCards).toEqual({
    "saved-swap": { type: "hidden" },
  });
});

it("ends a withdrawal that a restart interrupted, also with no wallet open", async () => {
  const details = { txid: "aa", address: "tb1q", amount_sats: 1, fee_sats: 1 };
  stubExtensionStorage({
    "persist:moksha-withdraw-v1": {
      shown: { flowId: "flow", step: { type: "Publishing", content: { details } } },
      fingerprint: "wallet",
    },
  });
  const { store } = await hydratedStore();
  expect(store.getState().withdraw.shown).toMatchObject({
    flowId: "flow",
    step: { type: "Failed", content: { maybe_published: true } },
  });
});

it("shows the light theme to a person who never picked one", async () => {
  stubExtensionStorage({});
  const { store } = await hydratedStore();
  expect(store.getState().settings.theme).toBe("light");
});

it("saves the card changes that the store derives from the swaps", async () => {
  stubExtensionStorage({
    "persist:moksha-swap-cards-v1": {
      dismissedCards: { "live-swap": { type: "hidden" } },
    },
  });
  const first = await hydratedStore();

  first.store.dispatch(
    engineEvent({
      channelName: "SwapDrivers",
      event: [
        {
          swap_id: "live-swap",
          run_id: "run",
          kind: SwapDriverKind.Resume,
          phase: SwapDriverPhase.Running,
        },
      ],
    }),
  );
  first.store.dispatch(
    engineEvent({
      channelName: "SwapStart",
      event: {
        flow_id: "empty-flow",
        step: { type: "Starting", content: { swap_id: "empty-swap" } },
        answered: false,
      },
    }),
  );
  first.store.dispatch(
    engineEvent({
      channelName: "SwapDriverTransition",
      event: {
        swap_id: "empty-swap",
        run_id: "run",
        kind: SwapDriverKind.Start,
        flow_id: "empty-flow",
        transition: { type: "Cancelled" },
      },
    }),
  );
  first.store.dispatch(
    engineEvent({
      channelName: "SwapDriverTransition",
      event: {
        swap_id: "ended-swap",
        run_id: "run",
        kind: SwapDriverKind.Resume,
        transition: { type: "Completed" },
      },
    }),
  );
  const swapId = "ended-swap";
  const { terminalId } = first.store.getState().swaps.drivers[swapId];
  first.store.dispatch(swapTerminalCardDismissed({ swapId, terminalId }));
  const changed = {
    "empty-swap": { type: "hidden" },
    "ended-swap": { type: "hidden" },
  };
  expect(first.store.getState().swapCards.dismissedCards).toEqual(changed);
  await first.saveSettings();

  const { store } = await hydratedStore();
  expect(store.getState().swapCards.dismissedCards).toEqual(changed);
});
