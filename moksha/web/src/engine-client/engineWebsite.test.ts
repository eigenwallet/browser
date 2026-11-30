// @vitest-environment jsdom
import { BitcoinLockEstimatePurpose, BitcoinNetwork } from "gui-shared/models";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ExtensionSnapshot } from "@/state/extensionProtocol";
import type {
  EngineChannel,
  EngineMessageHandler,
} from "./engineConnection";

class FakeTransport implements EngineChannel {
  readonly kind = "channel";
  send = vi.fn();
  close = vi.fn();
  private handler: EngineMessageHandler | null = null;

  onMessage(handler: EngineMessageHandler): void {
    this.handler = handler;
  }

  receive(message: object): void {
    this.handler!.message(JSON.stringify(message));
  }
}

vi.mock("./extensionTransport", async (original) => ({
  ...(await original<typeof import("./extensionTransport")>()),
  usesExtension: true,
}));

const bitcoin = {
  confirmed_sats: 200_000,
  pending_sats: 0,
  max_giveable_sats: 199_000,
  max_giveable_fee_sats: 1_000,
  chain_height: 100,
  address: "test-wallet-address",
};
const estimate = {
  query_id: "old-estimate",
  purpose: BitcoinLockEstimatePurpose.Entered,
  entered_sats: 120_000,
  lock_sats: 119_000,
  fee_sats: 1_000,
};
const wallet = {
  fingerprint: "test-wallet",
  network: "testnet",
  address: bitcoin.address,
  peer_id: "test-peer",
};

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function loadWebsite() {
  vi.resetModules();
  const { installEngineConnection } = await import("./engine");
  const { store } = await import("@/state/store");
  const { extensionSnapshot } = await import("@/state/extensionProtocol");
  const { walletReady } = await import("@/state/walletSlice");
  const { engineEvent } = await import("@/protocol/engineEvent");
  const lock = await import("@/state/bitcoinLockSlice");
  const transport = new FakeTransport();
  installEngineConnection(transport);

  const snapshot = (): ExtensionSnapshot =>
    JSON.parse(JSON.stringify(extensionSnapshot(store.getState())));
  store.dispatch(walletReady(wallet));
  store.dispatch(
    engineEvent({ channelName: "BitcoinWalletStatus", event: bitcoin }),
  );
  transport.receive({ extensionSnapshot: snapshot() });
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
  return { store, transport, snapshot, engineEvent };
}

it("invalidates a website's selected fee estimate when extension wallet status changes", async () => {
  const { store, transport, snapshot, engineEvent } = await loadWebsite();

  const changed = snapshot();
  changed.wallet.bitcoin = {
    ...bitcoin,
    max_giveable_sats: 198_000,
    max_giveable_fee_sats: 2_000,
  };
  transport.receive({ extensionSnapshot: changed });

  expect(store.getState().wallet.bitcoin).toEqual(changed.wallet.bitcoin);
  const state = store.getState().bitcoinLock;
  expect(state.bitcoinAmountInput).toBe("0.0012");
  expect(state.selectedBitcoinLockAmount).toBeNull();
  expect(state.bitcoinLockEstimates).toEqual({});
  expect(state.bitcoinLockEstimateStatus[estimate.purpose]).toEqual({
    type: "idle",
  });
  store.dispatch(
    engineEvent({ channelName: "BitcoinLockAmountEstimate", event: estimate }),
  );
  expect(store.getState().bitcoinLock.bitcoinLockEstimates).toEqual({});
});

it("preserves fee estimates and wallet identity during unrelated status pushes", async () => {
  const { store, transport, snapshot } = await loadWebsite();
  const previous = store.getState().wallet;

  const unrelated = snapshot();
  unrelated.captcha.captchaError = "unrelated";
  transport.receive({ extensionSnapshot: unrelated });

  expect(store.getState().wallet.bitcoin).toBe(previous.bitcoin);
  const state = store.getState().bitcoinLock;
  expect(state.selectedBitcoinLockAmount).toEqual(estimate);
  expect(state.bitcoinLockEstimates[estimate.purpose]).toEqual(estimate);
});

it("stops the page when the extension runs on another network", async () => {
  const { store, transport, snapshot } = await loadWebsite();
  const { BUILD_NETWORK } = await import("@/shared/lib/buildNetwork");
  const { selectEngineLifecycle } = await import("@/state/engineSlice");

  const other = snapshot();
  other.engine.network =
    BUILD_NETWORK === BitcoinNetwork.Mainnet
      ? BitcoinNetwork.Testnet
      : BitcoinNetwork.Mainnet;
  other.captcha.captchaError = "from the other network";
  transport.receive({ extensionSnapshot: other });

  expect(selectEngineLifecycle(store.getState())).toMatchObject({
    phase: "dead",
    death: {
      reason:
        "The engine message protocol failed: The website and extension use different networks",
    },
  });
  expect(store.getState().captcha.captchaError).toBeNull();
});
