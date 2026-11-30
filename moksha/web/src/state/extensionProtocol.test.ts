import {
  ApolloSwapState,
  type BidQuote,
  SwapDriverKind,
  SwapSetupErrorKind,
  SwapTransactionKind,
  SyncStartupTargetState,
  WalletOperationKind,
} from "gui-shared/models";
import { expect, it } from "vitest";
import {
  checkMakerAmount,
  publicEngineMessage,
  websiteCommand,
  extensionSnapshot,
  PRIVATE_ENGINE_ERROR,
  publicEngineError,
} from "./extensionProtocol";
import { engineSlice } from "./engineSlice";
import { BUILD_NETWORK } from "@/shared/lib/buildNetwork";
import { captchaSlice } from "./captchaSlice";
import { swapsSlice } from "./swapsSlice";
import { browserSettingsSlice } from "./browserSettingsSlice";
import { walletSlice } from "./walletSlice";
import { historySlice } from "./historySlice";
import { makerSlice } from "./makerSlice";
import { engineResourcesSlice } from "@/features/diagnostics/engineResourcesSlice";
import { walletSyncSlice } from "./walletSyncSlice";
import engineQueriesReducer from "./engineQueriesSlice";
import { engineEvent } from "@/protocol/engineEvent";
import { WebsiteRequestRefused } from "@/protocol/swapSetupErrors";

it.each([
  "SeedPhrase",
  "WalletSetup",
  "WalletBackup",
  "WalletReady",
  "CliLog",
  "CommandDone",
  "FutureSecretEvent",
])("never publishes %s to a website", (channelName) => {
  expect(
    publicEngineMessage(
      JSON.stringify({ channelName, event: { seed: "secret" } }),
    ),
  ).toBeNull();
});

it("gives a website public wallet and swap state but none of the wallet's secrets", () => {
  const secrets = {
    walletField: "secret-future-wallet-field",
    apolloSwap: "secret-apollo-swap",
    txid: "secret-txid",
    pastReceiveAddress: "secret-past-receive-address",
    pastState: "secret-past-state",
    pastSwapError: "secret-unreadable-swap-chain",
    otherOrigin: "other-site.test",
    refund: "secret-refund-address",
    monero: "secret-monero-address",
    diagnostic: "https://user:password@node.test/provider-secret?token=private",
    providerPath: "private-provider-token",
  };
  const pool = [
    { address: secrets.monero, percentage: 1, label: "user address" },
  ];
  const details = {
    btc_lock_amount: 10_000,
    btc_network_fee: 100,
    xmr_receive_amount: 1_000_000,
    monero_receive_pool: pool,
    swap_id: "swap",
    btc_amnesty_amount: 0,
    has_full_refund_signature: true,
    cancel_timelock: 20,
    punish_timelock: 40,
  };
  const engine = engineSlice.reducer(undefined, { type: "init" });
  const browserSettings = browserSettingsSlice.reducer(undefined, {
    type: "init",
  });
  const walletSync = walletSyncSlice.reducer(
    undefined,
    engineEvent({
      channelName: "ApolloStatus",
      event: {
        swaps: [
          { swap_id: secrets.apolloSwap, state: ApolloSwapState.Confirmed },
        ],
      },
    }),
  );
  const swaps = swapsSlice.reducer(undefined, { type: "init" });
  const syncSummary = {
    type: "Configured" as const,
    content: {
      servers: [
        {
          server_id: "id",
          whitelist_pending: true,
          quota_exceeded: false,
          url: `https://node.test/${secrets.providerPath}/`,
          startup: SyncStartupTargetState.Unconfirmed,
          health: {
            type: "Unavailable" as const,
            content: {
              failure: {
                reason: { type: "Network" as const },
                message: secrets.providerPath,
              },
              retry_attempt: 1,
              retry_in_ms: 1000,
              last_confirmation: { type: "Never" as const },
            },
          },
        },
      ],
      startup: {
        confirmed_targets: 0,
        configured_targets: 1,
        missing_targets: 0,
        unconfirmed_targets: 1,
      },
      rows: [],
    },
  };
  const state = {
    engine: {
      ...engine,
      lifecycle: {
        phase: "dead" as const,
        death: { reason: secrets.diagnostic },
        wasReady: true,
      },
    },
    captcha: {
      ...captchaSlice.reducer(undefined, { type: "init" }),
      captchaError: secrets.diagnostic,
      captchaRequest: { type: "failed" as const, error: secrets.diagnostic },
    },
    maker: {
      ...makerSlice.reducer(undefined, { type: "init" }),
      lastDialErrors: { peer: { error: secrets.diagnostic, at_ms: 1 } },
    },
    history: {
      ...historySlice.reducer(undefined, { type: "init" }),
      pastSwapsNextOffset: undefined,
      pastSwaps: [
        {
          type: "Readable" as const,
          content: {
            swap_id: "swap",
            btc_amount: 1,
            xmr_amount: 1,
            state_name: "done",
            finished_at_micros: 1,
            transactions: [
              { kind: SwapTransactionKind.BitcoinLock, txid: secrets.txid },
            ],
            monero_receive_address: secrets.pastReceiveAddress,
            states: [{ state_name: secrets.pastState, entered_at_micros: 1 }],
          },
        },
        {
          type: "Unreadable" as const,
          content: {
            swap_id: "unreadable-swap",
            finished_at_micros: 2,
            error: secrets.pastSwapError,
          },
        },
      ],
    },
    wallet: {
      ...walletSlice.reducer(undefined, { type: "init" }),
      wallet: {
        fingerprint: "id",
        network: "testnet",
        address: "btc",
        peer_id: "peer",
        futureKey: secrets.walletField,
      },
      walletSetup: {
        request_id: "setup",
        answered: false,
        step: {
          type: "BackupSeed" as const,
          content: { first_wallet_setup: true },
        },
      },
      walletOperations: {
        [WalletOperationKind.Sync]: {
          type: "Failed" as const,
          content: { error: secrets.diagnostic },
        },
      },
    },
    browserSettings: {
      ...browserSettings,
      endpoints: {
        ...browserSettings.endpoints,
        [BUILD_NETWORK]: {
          ...browserSettings.endpoints[BUILD_NETWORK],
          moneroAddress: secrets.monero,
          bitcoinRefundAddress: secrets.refund,
        },
      },
    },
    engineQueries: {
      ...engineQueriesReducer(undefined, { type: "init" }),
      pastSwaps: { type: "failed" as const, error: secrets.diagnostic },
    },
    engineResources: engineResourcesSlice.reducer(undefined, { type: "init" }),
    walletSync: { ...walletSync, syncSummary },
    swaps: {
      ...swaps,
      approvedDetails: { swap: details },
      startFlows: {
        flow: {
          swap_id: "swap",
          request: {
            flow_id: "flow",
            request_id: "request",
            answered: false,
            step: {
              type: "Approve",
              content: {
                details,
                context: {
                  website_origin: `https://${secrets.otherOrigin}`,
                  bitcoin_refund_address: secrets.refund,
                },
                expiration_ts: 1,
              },
            },
          },
        },
      },
      drivers: {
        swap: {
          kind: SwapDriverKind.Resume,
          phase: null,
          terminal: {
            type: "Failed" as const,
            content: { error: secrets.diagnostic },
          },
        },
      },
      progress: {
        swap: {
          curr: {
            type: "XmrRedeemed",
            content: { xmr_redeem_txids: ["tx"], xmr_receive_pool: pool },
          },
          prev: {
            type: "XmrRedeemPublished",
            content: {
              xmr_redeem_txids: ["tx"],
              xmr_receive_pool: pool,
              xmr_redeem_tx_hex: "00",
            },
          },
        },
        rejected: {
          swapId: "rejected",
          curr: {
            type: "CooperativeRedeemRejected" as const,
            content: { reason: secrets.diagnostic },
          },
          prev: null,
          quote: null,
        },
      },
    },
    rpc: {
      state: {
        approvalRequests: {
          offer: {
            request_id: "offer",
            request: { type: "LockBitcoin", content: details },
            request_status: { state: "Pending", content: { expiration_ts: 1 } },
          },
        },
      },
    },
  };
  const snapshot = extensionSnapshot(state as never);
  const text = JSON.stringify(snapshot);
  for (const secret of Object.values(secrets))
    expect(text).not.toContain(secret);
  const failedSync = extensionSnapshot({
    ...state,
    walletSync: {
      ...state.walletSync,
      syncSummary: {
        type: "Failed" as const,
        content: { error: secrets.diagnostic },
      },
    },
  } as never);
  expect(failedSync.walletSync.syncSummary?.type).toBe("Failed");
  expect(JSON.stringify(failedSync)).not.toContain(secrets.diagnostic);

  const engineSnapshot = snapshot.engine;
  expect(snapshot.wallet.wallet).toEqual({
    fingerprint: "id",
    network: "testnet",
    address: "btc",
    peer_id: "peer",
  });
  for (const field of ["walletSetup", "walletTransactions"])
    expect(engineSnapshot).not.toHaveProperty(field);
  for (const field of ["walletSetup", "walletSetupError", "lastKnownBalance"])
    expect(snapshot.wallet).not.toHaveProperty(field);
  expect(snapshot.walletSync).not.toHaveProperty("apolloStatus");
  for (const key of ["apolloStatus", "walletTransactions"])
    expect(snapshot.engineQueries).not.toHaveProperty(key);
  expect(JSON.parse(text).history.pastSwapsNextOffset).toBeNull();
  expect(snapshot.history.pastSwaps[1]).toEqual({
    type: "Unreadable",
    content: {
      swap_id: "unreadable-swap",
      finished_at_micros: 2,
      error: PRIVATE_ENGINE_ERROR,
    },
  });
  expect(snapshot.wallet.walletOperations[WalletOperationKind.Sync]?.type).toBe(
    "Failed",
  );
  expect(snapshot.swaps.drivers.swap.terminal?.type).toBe("Failed");
  expect(snapshot.engineQueries.pastSwaps.type).toBe("failed");
  const { lifecycle } = engineSnapshot;
  expect(lifecycle.phase === "dead" && lifecycle.death.reason).toBe(
    PRIVATE_ENGINE_ERROR,
  );
  expect(text).toContain("https://node.test");
  expect(
    snapshot.walletSync.syncSummary?.type === "Configured" &&
      snapshot.walletSync.syncSummary.content.servers[0].whitelist_pending,
  ).toBe(true);
  expect(snapshot.swaps.startFlows.flow.request.step.type).toBe("Approve");
  expect(snapshot.approvals.offer.request.content).toMatchObject({
    xmr_receive_amount: 1_000_000,
    monero_receive_pool: [],
  });
  expect(
    state.wallet.walletOperations[WalletOperationKind.Sync].content.error,
  ).toBe(secrets.diagnostic);
  expect(state.swaps.drivers.swap.terminal.content.error).toBe(
    secrets.diagnostic,
  );
  expect(syncSummary.content.servers[0].health.content.failure.message).toBe(
    secrets.providerPath,
  );
});

it.each([
  "get_seed_phrase",
  "get_setup_seed",
  "export_wallet_backup",
  "setup_wallet",
  "resolve_setup",
  "resolve_approval",
  "resolve_swap_start",
  "resolve_captcha",
  "resume_all_swaps",
  "apollo_status",
  "list_wallet_transactions",
  "future_command",
])("refuses the privileged command %s even after a site is approved", (cmd) => {
  expect(() => websiteCommand({ cmd, args: { accept: true } }, [])).toThrow(
    "only available in the extension",
  );
});

it.each([
  ...[
    "The maker is unavailable after CAPTCHA authorization",
    "The maker did not finish CAPTCHA verification in time",
    "The maker connection closed before CAPTCHA verification finished",
  ].map((message) => [`Could not connect: ${message}: ${message}`, message]),
  ["Could not open /Users/me/wallet.db", PRIVATE_ENGINE_ERROR],
])("tells a site %j as %j", (error, expected) => {
  expect(publicEngineError(error)).toBe(expected);
});

it("keeps dial errors from a site but not the connection state", () => {
  const message = (change: object) =>
    JSON.stringify({
      channelName: "PeerConnection",
      event: { peer_id: "peer", change },
    });

  expect(
    publicEngineMessage(
      message({ type: "DialError", content: "/dns4/private.example failed" }),
    ),
  ).toBeNull();
  const connection = message({ type: "Connection", content: "Connected" });
  expect(publicEngineMessage(connection)).toBe(connection);
});

it("uses the wallet's node configuration for a site's swap request", () => {
  const command = websiteCommand(
    {
      cmd: "start_swap",
      args: {
        maker: ["/maker"],
        btc_sats: 10000,
        monero_nodes: ["https://attacker.test"],
        extra: "discard",
      },
    },
    ["https://wallet-node.test"],
  );
  expect(command).toEqual({
    cmd: "start_swap",
    args: {
      maker: ["/maker"],
      btc_sats: 10000,
      monero_nodes: ["https://wallet-node.test"],
    },
  });
});

it.each([
  { monero_receive_address: "attacker" },
  { bitcoin_refund_address: "attacker" },
  { monero_receive_address: "" },
])("refuses a website that chooses a swap address: %j", (address) => {
  expect(() =>
    websiteCommand(
      {
        cmd: "start_swap",
        args: { maker: ["/maker"], btc_sats: 10000, ...address },
      },
      [],
    ),
  ).toThrow(WebsiteRequestRefused);
});

it.each([
  ["below", 999],
  ["above", 2_001],
])("refuses an amount %s the maker's quote", (_, sats) => {
  const quotes = {
    peer: { price: 1, min_quantity: 1_000, max_quantity: 2_000 },
  } as unknown as Record<string, BidQuote>;
  expect(() =>
    checkMakerAmount(["/dns4/maker/p2p/peer"], sats, quotes),
  ).toThrow(`The maker accepts between 1000 and 2000 sats, not ${sats}.`);
  expect(() =>
    checkMakerAmount(["/dns4/maker/p2p/peer"], 1_500, quotes),
  ).not.toThrow();
});

it("refuses an amount with no quote to check it against", () => {
  expect(() => checkMakerAmount(["/dns4/maker/p2p/peer"], 1, {})).toThrow(
    WebsiteRequestRefused,
  );
});

it.each([
  undefined,
  {},
  { maker: "not-an-array" },
  { maker: ["maker"], btc_sats: -1 },
])(
  "rejects malformed requests before they reach the extension review UI",
  (args) => {
    expect(() => websiteCommand({ cmd: "start_swap", args }, [])).toThrow(
      "Invalid website swap request",
    );
  },
);
