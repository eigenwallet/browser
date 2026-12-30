// @vitest-environment jsdom
import {
  BitcoinLockEstimatePurpose,
  WalletOperationKind,
} from "gui-shared/models";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ExtensionMessage,
  ExtensionPort,
} from "@/shared/lib/extensionApi";
import type { WidgetSnapshot } from "@/state/widgetSnapshot";
import type { WidgetChannel } from "./engineConnection";

class FakeTransport implements WidgetChannel {
  readonly kind = "widget";
  send = vi.fn();
  fail = vi.fn();
  private handler: ((data: string) => void) | null = null;

  onMessage(handler: (data: string) => void): void {
    this.handler = handler;
  }

  receive(message: object): void {
    this.handler!(JSON.stringify(message));
  }
}

vi.mock("@/extension/platform/extensionRole", async (original) => ({
  ...(await original<typeof import("@/extension/platform/extensionRole")>()),
  isWidget: true,
}));

const bitcoin = {
  revision: 1,
  max_giveable_sats: 199_000,
  max_giveable_fee_sats: 1_000,
};
const estimate = {
  query_id: "old-estimate",
  purpose: BitcoinLockEstimatePurpose.Entered,
  entered_sats: 120_000,
  lock_sats: 119_000,
  fee_sats: 1_000,
};

function snapshot(): WidgetSnapshot {
  return {
    engine: { phase: "ready" },
    captcha: {
      captchaChallenges: [],
      captchaError: null,
      captchaErrorRequest: null,
      captchaRetryFailures: 0,
      captchaRequest: { type: "idle" },
    },
    maker: { quotes: {}, nextRedialAttemptAtMs: {} },
    wallet: {
      wallet: "wallet-token",
      bitcoin,
      activeWalletOperation: null,
    },
    engineQueries: { swapDrivers: { type: "idle" } },
    swaps: {
      progress: {},
      drivers: {},
      startFlows: {},
    },
  };
}

beforeEach(() => {
  vi.stubGlobal("browser", {
    storage: {
      session: {
        get: async () => ({}),
        set: async () => undefined,
        remove: async () => undefined,
      },
    },
  });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function loadWidget() {
  vi.resetModules();
  const { installEngineConnection } = await import("./engine");
  const { store } = await import("@/state/store");
  const { engineEvent } = await import("@/protocol/engineEvent");
  const lock = await import("@/state/bitcoinLockSlice");
  const transport = new FakeTransport();
  installEngineConnection(transport);

  transport.receive({ widgetSnapshot: snapshot() });
  store.dispatch(
    lock.bitcoinQuickAmountSelected({ input: "0.0012", estimate }),
  );
  store.dispatch(
    lock.bitcoinLockEstimateRequested({
      purpose: estimate.purpose,
      request_id: estimate.query_id,
    }),
  );
  store.dispatch(
    engineEvent({ channelName: "BitcoinLockAmountEstimate", event: estimate }),
  );
  expect(store.getState().bitcoinLock.selectedBitcoinLockAmount).toEqual(
    estimate,
  );
  return { store, transport, engineEvent };
}

it.each([
  ["the spendable Bitcoin changes", 198_000, 2_000],
  [
    "only the revision changes",
    bitcoin.max_giveable_sats,
    bitcoin.max_giveable_fee_sats,
  ],
])(
  "invalidates a widget's selected fee estimate when %s",
  async (_, max, fee) => {
    const { store, transport, engineEvent } = await loadWidget();

    const changed = snapshot();
    changed.wallet.bitcoin = {
      revision: 2,
      max_giveable_sats: max,
      max_giveable_fee_sats: fee,
    };
    transport.receive({ widgetSnapshot: changed });

    expect(store.getState().widget.bitcoin).toEqual(changed.wallet.bitcoin);
    const state = store.getState().bitcoinLock;
    expect(state.bitcoinAmountInput).toBe("0.0012");
    expect(state.selectedBitcoinLockAmount).toBeNull();
    expect(state.bitcoinLockEstimates).toEqual({});
    expect(state.bitcoinLockEstimateStatus[estimate.purpose]).toEqual({
      type: "idle",
    });
    store.dispatch(
      engineEvent({
        channelName: "BitcoinLockAmountEstimate",
        event: estimate,
      }),
    );
    expect(store.getState().bitcoinLock.bitcoinLockEstimates).toEqual({});
  },
);

it("preserves fee estimates and wallet identity during unrelated pushes", async () => {
  const { store, transport } = await loadWidget();
  const previous = store.getState().widget;

  const unrelated = snapshot();
  unrelated.captcha.captchaError = "unrelated";
  unrelated.wallet.activeWalletOperation = WalletOperationKind.Sync;
  transport.receive({ widgetSnapshot: unrelated });

  expect(store.getState().widget.wallet).toBe(previous.wallet);
  expect(store.getState().widget.bitcoin).toBe(previous.bitcoin);
  const state = store.getState().bitcoinLock;
  expect(state.selectedBitcoinLockAmount).toEqual(estimate);
  expect(state.bitcoinLockEstimates[estimate.purpose]).toEqual(estimate);
});

it("starts over when the wallet changes, and holds no wallet when none is open", async () => {
  const { store, transport } = await loadWidget();
  const { selectWalletOpen } = await import("@/state/walletSlice");
  const { makerSubscriptionRequested } = await import("@/state/makerSlice");
  expect(store.getState().widget.wallet).toBe("wallet-token");
  expect(selectWalletOpen(store.getState())).toBe(true);
  store.dispatch(
    makerSubscriptionRequested({ maker: "maker", request_id: "request" }),
  );

  const other = snapshot();
  other.wallet.wallet = "other-wallet-token";
  transport.receive({ widgetSnapshot: other });
  expect(store.getState().widget.wallet).toBe("other-wallet-token");
  expect(store.getState().bitcoinLock.selectedBitcoinLockAmount).toBeNull();
  expect(store.getState().maker.makerSubscription).toBeNull();
  expect(store.getState().wallet.wallet).toBeNull();
  expect(store.getState().wallet.bitcoin).toBeNull();
  expect(store.getState().browserSettings.activeWallet).toBeNull();

  const closed = snapshot();
  closed.wallet = { wallet: null, bitcoin: null, activeWalletOperation: null };
  transport.receive({ widgetSnapshot: closed });
  expect(store.getState().widget.wallet).toBeNull();
  expect(selectWalletOpen(store.getState())).toBe(false);
});

async function loadPortWidget() {
  vi.resetModules();
  const { installEngineConnection, sendCommand } = await import("./engine");
  const transport = await import("@/widgetTransport");
  const { store } = await import("@/state/store");
  const sent: { type: string; id?: string }[] = [];
  const listeners: ((message: ExtensionMessage) => void)[] = [];
  const port: ExtensionPort = {
    name: "moksha-widget",
    postMessage: (message) => sent.push(message as { type: string }),
    disconnect: vi.fn(),
    onMessage: { addListener: (fn) => listeners.push(fn) },
    onDisconnect: { addListener: () => {} },
  };
  const host = (message: object) => {
    for (const listener of listeners) listener(message as ExtensionMessage);
  };
  const connected = transport.connectWidget("0".repeat(32), {
    runtime: { connect: () => port },
  } as unknown as Parameters<typeof transport.connectWidget>[1]);
  host({
    type: "ready",
    maker: { address: "/dns4/maker.test/tcp/443/wss/p2p/peer" },
    captchaUrl: "https://site.test/captcha.html",
  });
  installEngineConnection((await connected).engine);
  host({ type: "event", data: JSON.stringify({ widgetSnapshot: snapshot() }) });
  const pending = sendCommand({ cmd: "sync_wallet" });
  const request = sent.at(-1)!;
  return { transport, store, port, host, pending, request };
}

describe("a widget whose port breaks the protocol", () => {
  beforeEach(() => window.localStorage.clear());

  it.each([
    {
      name: "a malformed snapshot",
      message: { type: "event", data: JSON.stringify({ widgetSnapshot: {} }) },
      reason: "The engine message protocol failed:",
    },
    {
      name: "an answer to an unknown request",
      message: { type: "done", id: "unknown", command: "sync_wallet" },
      reason: "The engine completed unknown request unknown",
    },
    {
      name: "a second handshake",
      message: { type: "ready" },
      reason: "The wallet sent a second widget handshake",
    },
  ])(
    "closes the port with the reason of $name",
    async ({ message, reason }) => {
      const widget = await loadPortWidget();
      const lifecycle = widget.store.getState().engine.lifecycle;

      widget.host(message);

      await expect(widget.pending).rejects.toMatchObject({
        kind: "ExtensionDisconnected",
      });
      expect(widget.port.disconnect).toHaveBeenCalledOnce();
      const connection = widget.transport.widgetConnectionSnapshot();
      expect(connection.state).toBe("closed");
      expect(connection.state === "closed" && connection.detail).toContain(
        reason,
      );
      expect(widget.store.getState().engine.lifecycle).toBe(lifecycle);
      expect(Object.keys(window.localStorage)).toEqual([]);
    },
  );

  it("closes the port when an answer comes after the engine's death", async () => {
    const widget = await loadPortWidget();
    const dead = snapshot();
    dead.engine = { phase: "dead" };
    widget.host({
      type: "event",
      data: JSON.stringify({ widgetSnapshot: dead }),
    });

    widget.host({ type: "done", id: "unknown", command: "sync_wallet" });

    expect(widget.port.disconnect).toHaveBeenCalledOnce();
    await expect(widget.pending).rejects.toMatchObject({
      kind: "ExtensionDisconnected",
    });
    expect(Object.keys(window.localStorage)).toEqual([]);
  });
});
