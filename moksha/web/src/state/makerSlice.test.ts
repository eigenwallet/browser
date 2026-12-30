// @vitest-environment jsdom
import { type BidQuote, ConnectionStatus } from "gui-shared/models";
import { describe, expect, it } from "vitest";
import { engineEvent } from "@/protocol/engineEvent";
import { walletUiStateReceived } from "@/protocol/walletUiProtocol";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";
import { deploymentMaker } from "@/shared/lib/siteMaker";
import { extensionReconnected } from "./engineSlice";
import { widgetSnapshot, widgetSnapshotReceived } from "./widgetSnapshot";
import {
  captchaRetryAddresses,
  makerDialAddresses,
  makerSlice,
  makerSubscriptionCommandCompleted,
  makerSubscriptionFailed,
  makerSubscriptionRequested,
  makerSubscriptionRetryRequested,
} from "./makerSlice";
import { store } from "./store";
import { walletReady } from "./walletSlice";

const reduce = makerSlice.reducer;
const maker = deploymentMaker(BUILD_NETWORK).address;
const quote: BidQuote = {
  price: 0.005,
  min_quantity: 10_000,
  max_quantity: 1_000_000,
  refund_policy: { type: "FullRefund" },
} as BidQuote;

const newWallet = walletReady({
  fingerprint: "new-wallet",
  address: "new-address",
  network: "testnet",
  peer_id: "new-peer",
});

describe("makerSlice", () => {
  it("ignores stale failures and detects a completion without a peer event", () => {
    let state = reduce(
      undefined,
      makerSubscriptionRequested({ maker, request_id: "new" }),
    );
    state = reduce(
      state,
      makerSubscriptionFailed({
        maker,
        request_id: "old",
        error: "old failure",
      }),
    );
    expect(state.makerSubscription).toEqual({
      type: "requested",
      maker,
      request_id: "new",
    });

    state = reduce(
      state,
      makerSubscriptionCommandCompleted({ maker, request_id: "new" }),
    );
    expect(state.makerSubscription).toEqual({
      type: "failed",
      maker,
      error:
        "The engine completed the request without identifying the maker peer",
    });

    state = reduce(state, makerSubscriptionRetryRequested());
    expect(state.makerSubscription).toBeNull();
  });

  it("takes the subscription of the deployment's maker only", () => {
    let state = reduce(undefined, subscribed("/dns4/other/p2p/other-peer"));
    expect(state.makerSubscription).toBeNull();

    state = reduce(state, subscribed(maker));
    expect(state.makerSubscription).toEqual({
      type: "subscribed",
      maker,
      peer_id: "maker-peer",
    });
  });

  it("clears a scheduled deadline when its dial goes in flight", () => {
    let state = reduce(undefined, redial("maker-peer", 1_000, 42_000));

    state = reduce(
      state,
      connection("maker-peer", ConnectionStatus.Disconnected),
    );
    expect(state.nextRedialAttemptAtMs["maker-peer"]).toBe(43_000);

    state = reduce(state, connection("maker-peer", ConnectionStatus.Dialing));
    expect(state.nextRedialAttemptAtMs["maker-peer"]).toBeUndefined();
  });

  it("keeps the last dial error of each peer with its time of arrival", () => {
    const state = reduce(
      undefined,
      withArrival(
        engineEvent({
          channelName: "PeerConnection",
          event: {
            peer_id: "maker-peer",
            change: { type: "DialError", content: "broken pipe" },
          },
        }),
        5_000,
      ),
    );

    expect(state.lastDialErrors).toEqual({
      "maker-peer": { error: "broken pipe", at_ms: 5_000 },
    });
  });

  it("forgets everything of the previous wallet, and the subscription on a reconnect", () => {
    let state = reduce(undefined, subscribed(maker));
    state = reduce(state, quoted("maker-peer"));
    state = reduce(state, redial("maker-peer", 1_000, 1_000));

    const reconnected = reduce(state, extensionReconnected());
    expect(reconnected.makerSubscription).toBeNull();
    expect(reconnected.quotes).toEqual(state.quotes);
    expect(reconnected.nextRedialAttemptAtMs).toEqual(
      state.nextRedialAttemptAtMs,
    );

    expect(reduce(state, newWallet)).toEqual(
      reduce(undefined, { type: "init" }),
    );
  });
});

it("gives a widget its maker's quote and redial timer, and keeps its own subscription", () => {
  store.dispatch(newWallet);
  store.dispatch(makerSubscriptionRequested({ maker, request_id: "site" }));
  const snapshot = widgetSnapshot(
    {
      ...store.getState(),
      maker: {
        makerSubscription: { type: "subscribed", maker, peer_id: "maker-peer" },
        nextRedialAttemptAtMs: { "maker-peer": 9_000, "other-peer": 1 },
        lastDialErrors: { "maker-peer": { error: "/ip4/1.2.3.4", at_ms: 1 } },
        quotes: { "maker-peer": quote, "other-peer": quote },
      },
    },
    {
      makerPeer: "maker-peer",
      ownsSwap: () => true,
      walletToken: () => "token",
      bitcoinRevision: () => 1,
    },
  );
  expect(snapshot.maker).toEqual({
    quotes: { "maker-peer": quote },
    nextRedialAttemptAtMs: { "maker-peer": 9_000 },
  });

  store.dispatch(widgetSnapshotReceived(snapshot));
  expect(store.getState().maker).toEqual({
    makerSubscription: { type: "requested", maker, request_id: "site" },
    nextRedialAttemptAtMs: { "maker-peer": 9_000 },
    lastDialErrors: {},
    quotes: { "maker-peer": quote },
  });
});

it("gives a wallet tab the background page's maker state", () => {
  const owner = reduce(
    reduce(undefined, subscribed(maker)),
    quoted("maker-peer"),
  );

  store.dispatch(
    walletUiStateReceived({ maker: JSON.parse(JSON.stringify(owner)) }),
  );

  expect(store.getState().maker).toEqual(owner);
});

function subscribed(address: string) {
  return engineEvent({
    channelName: "MakerSubscribed",
    event: { maker: address, peer_id: "maker-peer" },
  });
}

function quoted(peerId: string) {
  return engineEvent({
    channelName: "MakerQuote",
    event: { peer_id: peerId, quote },
  });
}

function redial(peerId: string, inMs: number, receivedAtMs: number) {
  return withArrival(
    engineEvent({
      channelName: "PeerRedialScheduled",
      event: { peer_id: peerId, next_dial_in_ms: inMs },
    }),
    receivedAtMs,
  );
}

function connection(peerId: string, status: ConnectionStatus) {
  return engineEvent({
    channelName: "PeerConnection",
    event: { peer_id: peerId, change: { type: "Connection", content: status } },
  });
}

function withArrival<T extends { meta: { receivedAtMs: number } }>(
  action: T,
  receivedAtMs: number,
): T {
  return { ...action, meta: { receivedAtMs } };
}

it("dials the maker of the failed CAPTCHA for a new one", () => {
  const build = makerDialAddresses(BUILD_NETWORK);
  expect(captchaRetryAddresses(BUILD_NETWORK, null)).toEqual(build);
  expect(
    captchaRetryAddresses(BUILD_NETWORK, deploymentMaker(BUILD_NETWORK).address),
  ).toEqual(build);
  const other = "/dns4/other.test/tcp/443/wss/p2p/12D3KooWOther";
  expect(captchaRetryAddresses(BUILD_NETWORK, other)).toEqual([other]);
});
