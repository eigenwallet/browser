import {
  type BidQuote,
  BitcoinLockEstimatePurpose,
  ConnectionStatus,
  SwapDriverKind,
  StorageIssueReason,
  StorageKeyClass,
  SwapSetupErrorKind,
  WalletOperationKind,
} from "gui-shared/models";
import { expect, it } from "vitest";
import { engineSlice } from "./engineSlice";
import { captchaSlice } from "./captchaSlice";
import { makerSlice } from "./makerSlice";
import { walletSlice } from "./walletSlice";
import { historySlice, pastSwapsSlice } from "./historySlice";
import { swapsSlice } from "./swapsSlice";
import engineQueriesReducer from "./engineQueriesSlice";
import {
  connectedWebsitesChanged,
  websitesSlice,
  websiteStartChanged,
} from "./websitesSlice";
import { PRIVATE_ENGINE_ERROR } from "./extensionProtocol";
import {
  widgetEngineMessage,
  widgetSnapshot,
  type WidgetScope,
  type WidgetSource,
} from "./widgetSnapshot";

const MINE = "12D3KooWMine";
const OTHER = "12D3KooWOther";
const MAKER_ADDRESS = `/dns4/maker.test/tcp/443/wss/p2p/${MINE}`;
const SECRET = "secret";

const scope: WidgetScope = {
  makerPeer: MINE,
  ownsSwap: (swapId) => swapId === "mine",
  walletToken: () => "token",
  bitcoinRevision: () => 1,
};

const withFutureField = <T extends object>(value: T): T => ({
  ...value,
  future_field: SECRET,
});

const readyRow = (swap_id: string) => ({
  type: "Ready" as const,
  content: {
    swap_id,
    btc_amount: 1,
    xmr_amount: 2,
    maker_peer_id: "maker",
    btc_lock_fee: 3,
    cancel_timelock: 4,
    punish_timelock: 5,
    state_name: "BtcLocked",
    updated_at: "2026-11-30",
    warnings: [
      {
        key_class: StorageKeyClass.MoneroAddress,
        reason: StorageIssueReason.InvalidValue,
      },
    ],
  },
});

const sent = (value: unknown) => JSON.parse(JSON.stringify(value));

const quote = (price: number): BidQuote => ({
  price,
  min_quantity: 1,
  max_quantity: 2,
  refund_policy: {
    type: "PartialRefund",
    content: { anti_spam_deposit_ratio: 0.1 },
  },
  reserve_proof: { address: "reserve", proof: "proof", message: "message" },
});

const details = (swapId: string) => ({
  btc_lock_amount: 10_000,
  btc_network_fee: 100,
  xmr_receive_amount: 1_000_000,
  monero_receive_pool: [
    { address: `${SECRET}-monero`, percentage: 1, label: SECRET },
  ],
  swap_id: swapId,
  btc_amnesty_amount: 0,
  has_full_refund_signature: true,
  cancel_timelock: 20,
  punish_timelock: 40,
});

function filled(): WidgetSource & {
  history: ReturnType<typeof historySlice.reducer>;
  pastSwaps: ReturnType<typeof pastSwapsSlice.reducer>;
} {
  const init = { type: "init" };
  return {
    engine: {
      ...engineSlice.reducer(undefined, init),
      lifecycle: { phase: "downloading" },
    },
    captcha: {
      ...captchaSlice.reducer(undefined, init),
      captchaChallenges: [
        {
          request_id: "open",
          site_key: "site-key",
          maker_address: "/dns4/maker.test/tcp/443/wss/p2p/12D3KooWMaker",
          timeout_secs: 120,
          required: true,
          received_at_ms: 1_000,
        },
        {
          request_id: "elsewhere",
          site_key: "site-key",
          maker_address: "/dns4/maker.test/tcp/443/wss/p2p/12D3KooWMaker",
          timeout_secs: 120,
          required: false,
          received_at_ms: 2_000,
        },
      ],
      captchaOtherMethodsRunning: ["elsewhere"],
      captchaError: `/home/${SECRET} failed`,
      captchaErrorRequest: { request_id: "open", required: true },
      captchaErrorMaker: `/dns4/maker.test/tcp/443/wss/p2p/${MINE}`,
      captchaRetryFailures: 2,
      captchaRequest: withFutureField({
        type: "pending" as const,
        retryOf: "open",
      }),
      captchaAside: { request_id: "open", starts: ["flow"] },
    },
    maker: {
      makerSubscription: { type: "subscribed", maker: "m", peer_id: MINE },
      quotes: {
        [MINE]: withFutureField(quote(1)),
        [OTHER]: withFutureField(quote(2)),
      },
      nextRedialAttemptAtMs: { [MINE]: 9_000, [OTHER]: 8_000 },
      lastDialErrors: { [MINE]: { error: `/ip4/${SECRET}`, at_ms: 1 } },
    },
    wallet: {
      ...walletSlice.reducer(undefined, init),
      wallet: {
        fingerprint: `${SECRET}-fingerprint`,
        address: `${SECRET}-wallet-address`,
        network: "testnet",
        peer_id: `${SECRET}-peer`,
      },
      bitcoin: {
        confirmed_sats: 5,
        pending_sats: 6,
        max_giveable_sats: 3,
        max_giveable_fee_sats: 4,
        chain_height: 7,
        address: `${SECRET}-deposit-address`,
      },
      activeWalletOperation: WalletOperationKind.Sync,
      walletOperations: {
        [WalletOperationKind.Setup]: {
          type: "Failed",
          content: { error: SECRET },
        },
      },
      lastKnownBalance: { address: `${SECRET}-wallet-address`, sats: 11 },
    },
    history: {
      ...historySlice.reducer(undefined, init),
      resumableSwaps: [
        withFutureField(readyRow("mine")),
        readyRow("other"),
        {
          type: "Blocked",
          content: {
            key_class: StorageKeyClass.DocumentKey,
            reason: StorageIssueReason.MalformedKey,
          },
        },
      ],
      walletTransactions: [{ txid: SECRET }] as never,
    },
    pastSwaps: {
      ...pastSwapsSlice.reducer(undefined, init),
      rows: [
        { type: "Unreadable", content: { swap_id: "mine", error: SECRET } },
      ] as never,
    },
    engineQueries: {
      ...engineQueriesReducer(undefined, init),
      resumableSwaps: { type: "failed", error: SECRET },
      swapDrivers: { type: "ready" },
      pastSwaps: { type: "failed", error: SECRET },
    },
    swaps: {
      ...swapsSlice.reducer(undefined, init),
      progress: {
        mine: {
          swapId: "mine",
          quote: withFutureField(quote(3)),
          curr: {
            type: "XmrRedeemed",
            content: {
              xmr_redeem_txids: ["tx"],
              xmr_receive_pool: details("mine").monero_receive_pool,
            },
          },
          prev: {
            type: "CooperativeRedeemRejected",
            content: { reason: SECRET },
          },
        },
        other: {
          swapId: "other",
          quote: null,
          curr: { type: "Released" },
          prev: null,
        },
      } as never,
      drivers: {
        mine: withFutureField({
          kind: SwapDriverKind.Start,
          flow_id: "flow-mine",
          runId: SECRET,
          phase: null,
          terminal: {
            type: "Failed" as const,
            content: { error: SECRET, kind: SwapSetupErrorKind.Other },
          },
        }),
        other: { kind: SwapDriverKind.Resume, phase: null, terminal: null },
      },
      startFlows: {
        "flow-mine": {
          swap_id: "mine",
          settled: true,
          request: {
            flow_id: "flow-mine",
            request_id: SECRET,
            answered: true,
            step: {
              type: "Approve",
              content: {
                details: details("mine"),
                context: {
                  website_origin: `https://${SECRET}.test`,
                  bitcoin_refund_address: SECRET,
                },
                expiration_ts: 1,
                answer: true,
              },
            },
          },
        },
        "flow-other": {
          swap_id: "other",
          request: {
            flow_id: "flow-other",
            answered: false,
            step: { type: "Starting", content: { swap_id: "other" } },
          },
        },
      },
      approvedAmounts: {
        mine: { btc_amount: 1, xmr_amount: 2 },
        other: { btc_amount: 3, xmr_amount: 4 },
      },
      approvedDetails: { mine: details("mine"), other: details("other") },
    },
  };
}

it("gives a widget exactly these fields", () => {
  expect(sent(widgetSnapshot(filled(), scope))).toEqual({
    engine: { phase: "starting" },
    captcha: {
      captchaChallenges: [
        { request_id: "open", site_key: "site-key", required: true },
      ],
      captchaError: PRIVATE_ENGINE_ERROR,
      captchaErrorRequest: { request_id: "open", required: true },
      captchaRetryFailures: 2,
      captchaRequest: { type: "pending", retryOf: "open" },
    },
    maker: {
      quotes: { [MINE]: quote(1) },
      nextRedialAttemptAtMs: { [MINE]: 9_000 },
    },
    wallet: {
      wallet: "token",
      bitcoin: { revision: 1, max_giveable_sats: 3, max_giveable_fee_sats: 4 },
      activeWalletOperation: WalletOperationKind.Sync,
    },
    engineQueries: { swapDrivers: { type: "ready" } },
    swaps: {
      progress: {
        mine: {
          curr: { type: "XmrRedeemed" },
          prev: { type: "CooperativeRedeemRejected" },
        },
      },
      drivers: {
        mine: {
          kind: SwapDriverKind.Start,
          phase: null,
          terminal: {
            type: "Failed",
            content: {
              error: PRIVATE_ENGINE_ERROR,
              kind: SwapSetupErrorKind.Other,
            },
          },
        },
      },
      startFlows: {
        "flow-mine": {
          swap_id: "mine",
          request: { step: { type: "Approve", content: { answer: true } } },
        },
      },
    },
  });
});

it("gives a widget none of the parts that no code of the widget reads", () => {
  const snapshot = sent(widgetSnapshot(filled(), scope));
  expect(snapshot).not.toHaveProperty("history");
  expect(snapshot).not.toHaveProperty("pastSwaps");
  expect(snapshot.engineQueries).not.toHaveProperty("resumableSwaps");
  expect(snapshot.swaps).not.toHaveProperty("approvedAmounts");
  expect(snapshot.swaps).not.toHaveProperty("approvedDetails");
  expect(snapshot.swaps.drivers.mine).not.toHaveProperty("flow_id");
  expect(snapshot.swaps.drivers.mine).not.toHaveProperty("runId");
  expect(Object.keys(snapshot.swaps.progress.mine)).toEqual(["curr", "prev"]);
});

it("gives a widget no secret of the wallet", () => {
  expect(JSON.stringify(widgetSnapshot(filled(), scope))).not.toContain(SECRET);
});

it("gives a widget nothing of the connected websites or their makers", () => {
  let websites = websitesSlice.reducer(
    undefined,
    connectedWebsitesChanged([
      {
        origin: "https://other-site.test",
        makers: [{ label: "Other site maker", peerId: "12D3KooWOtherSite" }],
      },
    ]),
  );
  websites = websitesSlice.reducer(
    websites,
    websiteStartChanged({
      id: "held-start",
      origin: "https://other-site.test",
      privateWindow: true,
      maker: { label: "Other site maker", peerId: "12D3KooWOtherSite" },
      enteredSats: 1_000,
      step: "details",
    }),
  );
  websites = {
    ...websites,
    setupSite: { origin: "https://other-site.test", privateWindow: true },
  };
  const store: WidgetSource & { websites: typeof websites } = {
    ...filled(),
    websites,
  };
  const snapshot = JSON.stringify(widgetSnapshot(store, scope));
  for (const value of [
    "setupSite",
    "other-site.test",
    "Other site maker",
    "12D3KooWOtherSite",
    "held-start",
  ])
    expect(snapshot).not.toContain(value);
});

it("gives a widget the CAPTCHA failure of its own maker only", () => {
  const state = filled();
  const failed = {
    ...state,
    captcha: {
      ...state.captcha,
      captchaErrorMaker: `/dns4/maker.test/tcp/443/wss/p2p/${OTHER}`,
    },
  };
  const own = widgetSnapshot(failed, { ...scope, makerPeer: OTHER }).captcha;
  expect(own.captchaError).toBe(PRIVATE_ENGINE_ERROR);
  expect(own.captchaErrorRequest?.request_id).toBe("open");
  const other = widgetSnapshot(failed, scope).captcha;
  expect(other.captchaError).toBeNull();
  expect(other.captchaErrorRequest).toBeNull();
  expect(other.captchaRequest).toEqual({ type: "pending", retryOf: null });
  expect(other.captchaRetryFailures).toBe(0);
});

it("gives a widget only its own maker's quote and redial timer", () => {
  const { maker } = widgetSnapshot(filled(), { ...scope, makerPeer: OTHER });
  expect(maker).toEqual({
    quotes: { [OTHER]: quote(2) },
    nextRedialAttemptAtMs: { [OTHER]: 8_000 },
  });
  expect(
    widgetSnapshot(filled(), { ...scope, makerPeer: "12D3KooWNew" }).maker,
  ).toEqual({ quotes: {}, nextRedialAttemptAtMs: {} });
});

it("gives a widget only the swaps of its own website", () => {
  const other = widgetSnapshot(filled(), {
    ...scope,
    ownsSwap: (swapId) => swapId === "other",
  });
  for (const part of ["progress", "drivers"] as const)
    expect(Object.keys(other.swaps[part])).toEqual(["other"]);
  expect(other.swaps.startFlows).toEqual({
    "flow-other": { swap_id: "other", request: { step: { type: "Starting" } } },
  });

  const none = widgetSnapshot(filled(), { ...scope, ownsSwap: () => false });
  for (const part of Object.values(none.swaps)) expect(part).toEqual({});
});

it("names a dead engine without its reason, and no wallet as null", () => {
  const state = filled();
  state.engine = {
    ...state.engine,
    lifecycle: {
      phase: "dead",
      death: { reason: `/home/${SECRET}/engine.wasm trapped` },
      wasReady: true,
    },
  };
  state.wallet = { ...state.wallet, wallet: null, bitcoin: null };
  const snapshot = widgetSnapshot(state, scope);
  expect(snapshot.engine).toEqual({ phase: "dead" });
  expect(snapshot.wallet.wallet).toBeNull();
  expect(snapshot.wallet.bitcoin).toBeNull();
});

const events = {
  makerAddress: MAKER_ADDRESS,
  makerPeer: MINE,
  ownsEstimate: (queryId: string) => queryId === "mine",
};
const event = (channelName: string, payload: object) =>
  JSON.stringify({ channelName, event: payload });

it.each([
  "SeedPhrase",
  "WalletSetup",
  "WalletBackup",
  "WalletReady",
  "CliLog",
  "CommandDone",
  "QuotesProgress",
  "MakerQuote",
  "PeerRedialScheduled",
  "FutureSecretEvent",
])("never gives a widget %s", (channelName) => {
  expect(
    widgetEngineMessage(event(channelName, { seed: SECRET }), events),
  ).toBeNull();
});

it("gives a widget only the answers to its own estimates", () => {
  const estimate = (query_id: string) =>
    event("BitcoinLockAmountEstimate", {
      query_id,
      purpose: BitcoinLockEstimatePurpose.Entered,
      entered_sats: 3,
      lock_sats: 2,
      fee_sats: 1,
      future_field: SECRET,
    });
  expect(widgetEngineMessage(estimate("other"), events)).toBeNull();
  expect(JSON.parse(widgetEngineMessage(estimate("mine"), events)!)).toEqual({
    channelName: "BitcoinLockAmountEstimate",
    event: {
      query_id: "mine",
      purpose: BitcoinLockEstimatePurpose.Entered,
      entered_sats: 3,
      lock_sats: 2,
      fee_sats: 1,
    },
  });
});

it("gives a widget only the subscription of its own maker", () => {
  const subscribed = (maker: string, peer_id: string) =>
    event("MakerSubscribed", { maker, peer_id });
  expect(
    widgetEngineMessage(
      subscribed(`/dns4/other.test/tcp/443/wss/p2p/${OTHER}`, OTHER),
      events,
    ),
  ).toBeNull();
  expect(
    JSON.parse(widgetEngineMessage(subscribed(MAKER_ADDRESS, MINE), events)!),
  ).toEqual({
    channelName: "MakerSubscribed",
    event: { maker: MAKER_ADDRESS, peer_id: MINE },
  });
});

it("gives a widget only the connection state of its own maker", () => {
  const change = (peer_id: string, change: object) =>
    event("PeerConnection", { peer_id, change });
  const connected = { type: "Connection", content: ConnectionStatus.Connected };
  expect(widgetEngineMessage(change(OTHER, connected), events)).toBeNull();
  for (const other of [
    { type: "DialError", content: `/dns4/${SECRET} failed` },
    { type: "LastAddress", content: `/dns4/${SECRET}` },
  ])
    expect(widgetEngineMessage(change(MINE, other), events)).toBeNull();
  expect(
    JSON.parse(widgetEngineMessage(change(MINE, connected), events)!),
  ).toEqual({
    channelName: "PeerConnection",
    event: { peer_id: MINE, change: connected },
  });
});

it("identifies a pending retry only for the widget's current failure", () => {
  const state = filled();
  state.captcha.captchaRequest = { type: "pending", retryOf: "open" };
  const pending = (makerPeer: string) =>
    sent(widgetSnapshot(state, { ...scope, makerPeer })).captcha.captchaRequest;
  expect(pending(MINE)).toEqual({ type: "pending", retryOf: "open" });
  expect(pending(OTHER)).toEqual({ type: "pending", retryOf: null });
  state.captcha.captchaErrorRequest = { request_id: "newer", required: true };
  expect(pending(MINE)).toEqual({ type: "pending", retryOf: null });
});
